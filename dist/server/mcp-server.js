/**
 * cursor-mcp-chat - MCP服务器实现
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SetLevelRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { randomUUID } from 'crypto';
import { APP_NAME, MCPError } from '../types/index.js';
import { logger } from '../utils/logger.js';
import { LocalBackend } from './feedback-backend.js';
import { DaemonBackend } from '../daemon/daemon-backend.js';
import { onStdinClosed } from '../utils/stdin-watch.js';
import { VERSION } from '../version.js';
import { MAX_WAIT_SECONDS, MIN_SESSION_TIMEOUT_SECONDS, MIN_WAIT_SECONDS } from './wait-limits.js';
import { buildPendingToolContent } from '../utils/pending-images.js';
import { ConversationClaims, claimKey } from '../utils/conversation-claims.js';
import { safeWaitSeconds, startProgressKeepalive } from '../utils/progress-keepalive.js';
import { buildWaitingText, resolveWaitSeconds } from '../utils/wait-policy.js';
// 连接存活探测间隔（毫秒），用 ping 请求（双向）发现 transport 是否已断。
// 注意：实测 ping 不能重置 Cursor 对单次工具调用的 120 秒空闲超时，
// 长阻塞调用靠 utils/progress-keepalive 发 progress 通知续命。
const HEARTBEAT_INTERVAL_MS = 30000;
// 心跳连续失败多少次后销毁会话。
// 2026-07-03 调整 3 → 20（约 10 分钟容忍）：Cursor 客户端在跑重活（本地批量 TTS、大文件打包等）时
// 会几分钟不回 ping，旧阈值 3 次(约1分钟)就把会话杀了，导致用户正在 feedback 窗口打字时对话突然中断，
// 必须手动关开 MCP 才能重连。会话本身占用极小，宁可长时间保留也不要误杀活会话。
const HEARTBEAT_MAX_FAILURES = 20;
/**
 * MCP服务器类
 */
export class MCPServer {
    mcpServer;
    // 只有「网页服务嵌在本进程里」的模式（HTTP 传输、--web、测试）才会加载它；
    // 默认的 stdio 模式本进程不监听任何端口，工具调用转发给后台服务（见 daemon/）
    webServer;
    webServerLoading;
    backend;
    embedded = false;
    /** 这个 MCP 进程（= 一个 Cursor 窗口）的标识：后台同时接待多个窗口，没有标题的对话靠它区分 */
    clientKey = `${process.pid}-${Date.now().toString(36)}`;
    config;
    isRunning = false;
    isMcpRunning = false;
    heartbeatTimer = null;
    heartbeatFailures = 0;
    httpSessions = new Map();
    transportMode = 'stdio';
    // 每个反馈会话已经续等了几次、从什么时候开始等：写进 waiting 的返回文字，让每次内容都不一样
    waitProgress = new Map();
    constructor(config) {
        this.config = config;
        // stdio 模式使用的默认实例（HTTP 模式下每个会话有自己的实例）
        this.mcpServer = this.createServerInstance();
        // 设置全局日志回调（广播到所有活跃会话）
        this.setupLogging();
    }
    /**
     * 创建一个完整的 McpServer 实例（含工具注册和日志处理）
     * HTTP 多会话模式下每个客户端会话独享一个实例
     */
    createServerInstance() {
        const server = new McpServer({
            name: APP_NAME,
            version: VERSION
        }, {
            capabilities: {
                tools: {},
                logging: {}
            }
        });
        server.server.oninitialized = () => {
            logger.info('MCP初始化完成');
        };
        this.registerTools(server);
        // 处理日志级别设置请求（每个实例都要注册）
        server.server.setRequestHandler(SetLevelRequestSchema, async (request) => {
            const level = request.params.level;
            logger.setMCPLogLevel(level);
            logger.info(`MCP日志级别已设置为: ${level}`);
            return {};
        });
        return server;
    }
    /**
     * 从各种可能的参数名中提取 work_summary 内容
     * AI 模型经常用错参数名，这里做兼容处理
     */
    extractWorkSummary(args) {
        const aliasKeys = [
            'work_summary',
            'workSummary',
            'work-summary',
            'summary',
            'message',
            'content',
            'text',
            'feedback',
            'description',
            'report',
            'work_report',
            'workReport',
            'result',
            'output',
            'detail',
            'details',
            'body',
            'info',
            'note',
            'notes',
            'comment',
            'task_summary',
            'taskSummary',
            'question',
            'prompt',
            'ask',
        ];
        for (const key of aliasKeys) {
            if (args[key] !== undefined && args[key] !== null) {
                const val = args[key];
                if (typeof val === 'string' && val.trim().length > 0) {
                    if (key !== 'work_summary') {
                        logger.info(`参数兼容: 将 "${key}" 映射为 "work_summary"`);
                    }
                    return val;
                }
            }
        }
        for (const [key, val] of Object.entries(args)) {
            if (key === 'title' || key === 'project')
                continue; // 标题不是汇报内容
            if (typeof val === 'string' && val.trim().length > 0) {
                logger.info(`参数兜底: 将未知参数 "${key}" 作为 work_summary 使用`);
                return val;
            }
        }
        return '(AI未提供工作汇报内容)';
    }
    /**
     * 注册MCP工具函数
     */
    registerTools(mcpServer) {
        // ========== 异步反馈句柄 ==========
        mcpServer.registerTool('collect_feedback', {
            description: 'Create a feedback session and return immediately. The result contains session_id. ' +
                `After this tool returns, call wait_feedback with that session_id (blocks up to ${Math.round(MAX_WAIT_SECONDS / 60)} minutes per call, do not pass wait_seconds); ` +
                'call it again while status is waiting, and never write a final answer while the session is still waiting. ' +
                'Do not call collect_feedback repeatedly for the same session. ' +
                'Pass the same short `title` (project or task name) on every call so reports are grouped into one conversation in the chat page. ' +
                'If a wait result says [待机] (standby), call collect_feedback again with work_summary set to "." and the same title; do not rewrite the report.',
            inputSchema: {
                title: z.string().optional().describe('对话标题，就是聊天页左侧列表里这个对话的名字：项目名或本次任务的简短名称（20 字内）。同一个 Cursor 对话每次调用必须传完全相同的标题；同时开着多个 Cursor 对话时，每个对话用不同标题，页面会分成不同的对话并行显示'),
                project: z.string().optional().describe('Alias for title'),
                work_summary: z.string().optional().describe('AI工作汇报内容（支持 Markdown）。续等时只填 "."'),
                summary: z.string().optional().describe('Alias for work_summary'),
                message: z.string().optional().describe('Alias for work_summary'),
                content: z.string().optional().describe('Alias for work_summary'),
                text: z.string().optional().describe('Alias for work_summary'),
                feedback: z.string().optional().describe('Alias for work_summary'),
                description: z.string().optional().describe('Alias for work_summary'),
                report: z.string().optional().describe('Alias for work_summary'),
                question: z.string().optional().describe('Alias for work_summary'),
                prompt: z.string().optional().describe('Alias for work_summary')
            }
        }, async (args) => {
            const workSummary = this.extractWorkSummary(args);
            // 会话自己的超时必须比熔断线（默认 1 小时）还长：否则会话在熔断前到期，AI 会被「[待机]」叫醒、白白多一次收尾的机会
            const timeoutSeconds = Math.max(this.config.dialogTimeout, MIN_SESSION_TIMEOUT_SECONDS);
            const backend = this.getBackend();
            const rawTitle = [args['title'], args['project']].find((v) => typeof v === 'string' && v.trim());
            // 钩子在工具执行前认领了“这次调用来自哪个 Cursor 对话”（没装钩子时没有，回退到按 title 归并）
            const claim = ConversationClaims.take(claimKey(args));
            const session = await backend.createSession(workSummary, timeoutSeconds, {
                ...(rawTitle ? { title: rawTitle.trim() } : {}),
                ...(claim ? { conversationId: claim.conversationId, ...(claim.chatName ? { chatName: claim.chatName } : {}) } : {})
            });
            logger.mcp('collect_feedback', { work_summary: workSummary, session_id: session.session_id }, session);
            // 续等次数和累计等待时长从会话创建那一刻算起
            this.waitProgress.set(session.session_id, { count: 0, since: Date.now() });
            return {
                content: [{
                        type: 'text',
                        text: [
                            '反馈会话已创建，MCP 请求已立即返回。',
                            `session_id: ${session.session_id}`,
                            'status: waiting',
                            `反馈页面: ${this.getFeedbackUrlFromSnapshot(session)}`,
                            '下一步：调用 wait_feedback({ session_id })（不要传 wait_seconds，它会一次挂住很久）；若仍为 waiting，直接再次调用 wait_feedback，不要输出最终回答。'
                        ].join('\n')
                    }],
                isError: false
            };
        });
        mcpServer.registerTool('wait_feedback', {
            description: `Block until the user replies, for up to ${Math.round(MAX_WAIT_SECONDS / 60)} minutes per call (keepalive is sent automatically). ` +
                'Use the session_id returned by collect_feedback. Do NOT pass wait_seconds: the server always waits as long as it safely can. ' +
                'If status is waiting, immediately call wait_feedback again; a waiting result is normal, never write a final answer while waiting.',
            inputSchema: {
                session_id: z.string().min(1).describe('collect_feedback返回的session_id'),
                wait_seconds: z.number().int().min(1).max(MAX_WAIT_SECONDS).optional().describe('不要传：服务端会一次等到安全上限。传了比上限小的值也会被抬到下限')
            }
        }, async (args, extra) => {
            const sessionId = typeof args['session_id'] === 'string' ? args['session_id'] : '';
            // AI 传的 wait_seconds 只是个建议：太短会让模型每隔几十秒就多一次「收尾」的机会，所以抬到下限（默认=上限）
            const requested = resolveWaitSeconds(args['wait_seconds'], {
                min: MIN_WAIT_SECONDS,
                max: MAX_WAIT_SECONDS
            });
            // 客户端没给 progressToken 就没法续命，Cursor 会在 120 秒空闲时掐断，此时自动缩短等待
            const waitSeconds = safeWaitSeconds(extra, requested);
            const backend = this.getBackend();
            // 先开始续命再去找后台：后台没起来时拉起它要几秒，这段时间也不能让 Cursor 觉得调用卡死
            const stopKeepalive = startProgressKeepalive(extra, waitSeconds, '等待用户回复中');
            try {
                const result = await backend.waitForFeedback(sessionId, waitSeconds, extra.signal);
                return await this.formatFeedbackSessionResult(result, true);
            }
            finally {
                stopKeepalive();
            }
        });
        mcpServer.registerTool('poll_feedback', {
            description: 'Immediately query a feedback session without waiting. Use after wait_feedback returns waiting, ' +
                'or to recover a result after a client reconnects.',
            inputSchema: {
                session_id: z.string().min(1).describe('collect_feedback返回的session_id')
            }
        }, async (args) => {
            const sessionId = typeof args['session_id'] === 'string' ? args['session_id'] : '';
            const result = await this.getBackend().pollFeedback(sessionId);
            return await this.formatFeedbackSessionResult(result);
        });
        // ========== check_pending_instructions ==========
        // 取出（FIFO）+ 立即从 pending 队列移除 + 归档到 history
        // agent 工作流：
        //   每次 collect_feedback 之前先调这个，
        //   返回非空 → 先把这些指令做掉再调本工具直到空 → 再 collect_feedback
        // 只取调用方这个对话的指令：传 title（和 collect_feedback 用的同一个）；不传就按本进程汇报过的对话。
        mcpServer.registerTool('check_pending_instructions', {
            description: 'Check if the user has inserted any out-of-band instructions during your work. ' +
                'Call this BEFORE collect_feedback. If the returned list is non-empty, ' +
                'address those instructions first (FIFO order), then call this tool again. ' +
                'Only call collect_feedback when this tool returns an empty list. ' +
                'Pass the same `title` you use for collect_feedback so you only receive instructions meant for this conversation.',
            inputSchema: {
                title: z.string().optional().describe('和 collect_feedback 完全相同的对话标题：只取这个对话的排队指令；多个 Cursor 对话同时开着时必须传'),
                project: z.string().optional().describe('Alias for title')
            }
        }, async (args) => {
            try {
                const rawTitle = [args['title'], args['project']].find((v) => typeof v === 'string' && v.trim());
                const taken = await this.getBackend().takePendingInstructions(rawTitle?.trim());
                if (!taken.length) {
                    return {
                        content: [{ type: 'text', text: 'NO_PENDING_INSTRUCTIONS' }],
                        isError: false
                    };
                }
                logger.info(`check_pending_instructions: 取走 ${taken.length} 条`);
                return {
                    // 文字 + 排队时带的图片（真正的 image 内容块）
                    content: buildPendingToolContent(taken),
                    isError: false
                };
            }
            catch (error) {
                logger.error('check_pending_instructions failed:', error);
                return {
                    content: [{ type: 'text', text: `Error: ${error.message}` }],
                    isError: true
                };
            }
        });
        if (logger.getLevel() !== 'silent') {
            logger.info('MCP工具函数注册完成');
        }
    }
    /**
     * 设置MCP日志功能（全局回调，只设置一次）
     */
    setupLogging() {
        logger.setMCPLogCallback((message) => {
            this.sendLogNotification(message).catch(() => {
                // 静默处理错误，避免未处理的Promise拒绝
            });
        });
        logger.info('MCP日志功能已设置');
    }
    /**
     * 发送MCP日志通知
     * stdio 模式发给默认实例；HTTP 模式广播给所有活跃会话
     */
    async sendLogNotification(message) {
        const payload = {
            method: 'notifications/message',
            params: {
                level: message.level,
                logger: message.logger,
                data: message.data
            }
        };
        const targets = this.transportMode === 'http'
            ? [...this.httpSessions.values()].map(s => s.server)
            : [this.mcpServer];
        for (const server of targets) {
            try {
                await server.server.notification(payload);
            }
            catch {
                // 单个会话通知失败不影响其他会话
            }
        }
    }
    /** 加载（只创建对象，不启动监听）网页服务；多次调用拿到的是同一个 */
    loadWebServer() {
        this.webServerLoading ??= import('./web-server.js').then(({ WebServer }) => (this.webServer = new WebServer(this.config)));
        return this.webServerLoading;
    }
    /** 工具背后干活的后端：嵌入模式（网页服务在本进程）直接调用，默认转发给后台服务 */
    getBackend() {
        this.backend ??= this.embedded
            ? new LocalBackend(() => this.loadWebServer())
            : new DaemonBackend(this.config, this.clientKey);
        return this.backend;
    }
    getFeedbackUrlFromSnapshot(snapshot) {
        return snapshot.feedback_url
            || this.config.serverBaseUrl
            || `http://${this.config.serverHost || 'localhost'}:${this.backend?.port ?? this.config.webPort}`;
    }
    async formatFeedbackSessionResult(result, countWait = false) {
        if (result.status === 'completed' || result.status === 'timed_out') {
            this.waitProgress.delete(result.session_id);
            // 用户的回复这一刻才真正交到 AI 手里：标记「已取走」，stop 钩子靠它判断有没有回复被漏掉。
            // 必须在把结果交出去之前标记完：AI 拿到回复后马上结束本轮时，stop 钩子紧接着就会来查
            if (result.status === 'completed')
                await this.getBackend().markReplyDelivered(result.session_id);
            const content = this.formatFeedbackForMCP(result.feedback || []);
            content.unshift({
                type: 'text',
                text: `反馈会话 ${result.session_id} 状态: ${result.status}`
            });
            return { content, isError: false };
        }
        if (result.status === 'not_found' || result.status === 'error' || result.status === 'cancelled') {
            this.waitProgress.delete(result.session_id);
            return {
                content: [{
                        type: 'text',
                        text: `反馈会话 ${result.session_id} 状态: ${result.status}。${result.message || ''}`.trim()
                    }],
                isError: result.status === 'not_found' || result.status === 'error'
            };
        }
        // 仍在等待：只有 wait_feedback 返回才算一次「续等」；poll 只是顺手看一眼，不计数
        const now = Date.now();
        const progress = this.waitProgress.get(result.session_id) ?? { count: 0, since: now };
        if (countWait)
            progress.count += 1;
        this.waitProgress.set(result.session_id, progress);
        return {
            content: [{
                    type: 'text',
                    text: buildWaitingText({
                        sessionId: result.session_id,
                        remainingSeconds: result.remaining_seconds ?? 0,
                        waitCount: Math.max(1, progress.count),
                        elapsedMs: now - progress.since
                    })
                }],
            isError: false
        };
    }
    /**
     * 将反馈数据格式化为MCP内容（支持图片显示）
     */
    formatFeedbackForMCP(feedback) {
        if (feedback.length === 0) {
            return [{
                    type: 'text',
                    text: '未收到用户反馈'
                }];
        }
        const content = [];
        // 添加总结文本
        content.push({
            type: 'text',
            text: `收到 ${feedback.length} 条用户反馈：\n`
        });
        feedback.forEach((item, index) => {
            // 添加反馈标题
            content.push({
                type: 'text',
                text: `\n--- 反馈 ${index + 1} ---`
            });
            // 添加文字反馈
            if (item.text) {
                content.push({
                    type: 'text',
                    text: `文字反馈: ${item.text}`
                });
            }
            // 添加图片（转换为base64格式）
            if (item.images && item.images.length > 0) {
                content.push({
                    type: 'text',
                    text: `图片数量: ${item.images.length}`
                });
                item.images.forEach((img, imgIndex) => {
                    // 添加图片信息
                    content.push({
                        type: 'text',
                        text: `图片 ${imgIndex + 1}: ${img.name} (${img.type}, ${(img.size / 1024).toFixed(1)}KB)`
                    });
                    // 添加图片内容（Cursor格式）
                    if (img.data) {
                        // 确保是纯净的base64数据（移除data:image/...;base64,前缀）
                        const base64Data = img.data.replace(/^data:image\/[^;]+;base64,/, '');
                        content.push({
                            type: 'image',
                            data: base64Data, // 纯净的base64字符串
                            mimeType: img.type
                        });
                    }
                });
            }
            // 添加时间戳
            content.push({
                type: 'text',
                text: `提交时间: ${new Date(item.timestamp).toLocaleString()}\n`
            });
        });
        return content;
    }
    /**
     * 启动MCP服务器
     * 根据环境变量 MCP_TRANSPORT_MODE 选择传输：
     *   - stdio（默认）：作为 Cursor 的 stdio 子进程
     *   - http：作为独立进程，暴露 Streamable HTTP 端点 /mcp 在 webServer 上
     */
    async start() {
        if (this.isRunning) {
            logger.warn('MCP服务器已在运行中');
            return;
        }
        const envMode = (process.env['MCP_TRANSPORT_MODE'] || 'stdio').toLowerCase();
        this.transportMode = envMode === 'http' ? 'http' : 'stdio';
        try {
            logger.info(`正在启动MCP服务器 (transport=${this.transportMode})...`);
            if (this.transportMode === 'http') {
                await this.startHttpMode();
            }
            else {
                await this.startStdioMode();
            }
            this.isRunning = true;
            this.isMcpRunning = true;
            logger.info('MCP服务器启动成功');
            // 全局心跳仅 stdio 模式需要；HTTP 模式改为每会话独立心跳
            if (this.transportMode === 'stdio') {
                this.startHeartbeat();
            }
        }
        catch (error) {
            logger.error('MCP服务器启动失败:', error);
            throw new MCPError('Failed to start MCP server', 'SERVER_START_ERROR', error);
        }
    }
    /**
     * 启动 stdio 模式（作为 Cursor 子进程）
     */
    async startStdioMode() {
        const transport = new StdioServerTransport();
        transport.onerror = (error) => {
            logger.error('MCP传输错误:', error);
        };
        transport.onclose = () => {
            logger.info('MCP stdio 传输连接已关闭');
            this.isRunning = false;
            this.isMcpRunning = false;
            this.stopHeartbeat();
        };
        // 添加消息调试
        const originalOnMessage = transport.onmessage;
        transport.onmessage = (message) => {
            logger.debug('📥 收到MCP消息:', JSON.stringify(message, null, 2));
            if (originalOnMessage) {
                originalOnMessage(message);
            }
        };
        const originalSend = transport.send.bind(transport);
        transport.send = (message) => {
            logger.debug('📤 发送MCP消息:', JSON.stringify(message, null, 2));
            return originalSend(message);
        };
        await this.mcpServer.connect(transport);
        // 本进程不带网页服务（聊天页由后台服务持有，见 daemon/），所以退出信号一来直接走人
        // （stdio-bootstrap 挂了监听，Node 默认的“收到信号就退出”会失效，这里补上）。
        const quit = (reason) => {
            logger.info(`${reason}，退出`);
            process.exit(0);
        };
        process.on('SIGINT', () => quit('收到 SIGINT 信号'));
        process.on('SIGTERM', () => quit('收到 SIGTERM 信号'));
        if (process.platform === 'win32')
            process.on('SIGBREAK', () => quit('收到 SIGBREAK 信号'));
        // Cursor 把管道关了（窗口关闭 / 重连前丢弃旧进程）就不会再有请求进来：不能留一个没人要的进程。
        // 进程退出时正在进行的等待请求随连接一起断开，后台会把那次等待记为「被取消」。
        onStdinClosed(process.stdin, () => quit('Cursor 已关闭 stdio 管道'));
    }
    /**
     * 启动 HTTP/SSE 模式（独立进程，Cursor 通过 url 连接）
     * 使用 Streamable HTTP transport，支持 SSE 流式推送
     *
     * 多会话设计（v2.1.4）：
     * - 按 mcp-session-id 维护 transport map，每个 Cursor 窗口一个独立会话
     * - 新客户端 initialize 只新建自己的会话，不再拆掉别人的 transport
     *   （旧版单 transport 设计会导致：窗口 A 正挂着 collect_feedback 等用户反馈时，
     *    窗口 B 的 initialize 把通道拆了，A 的结果永远回不去）
     * - 每个会话独立心跳，连续失败则只销毁该会话
     */
    async startHttpMode() {
        // 这个模式本身就是一个独立的服务进程：网页服务直接嵌在里面（/mcp 路由要挂在它上面）
        this.embedded = true;
        const web = await this.loadWebServer();
        await web.start();
        // 把 /mcp 路由挂到 webServer 上
        web.attachMcpTransport(async (req, res, parsedBody) => {
            const body = parsedBody;
            const sessionIdHeader = req.headers['mcp-session-id'];
            // 1) 带 session id 的请求 → 路由到对应会话
            if (sessionIdHeader) {
                const session = this.httpSessions.get(sessionIdHeader);
                if (session) {
                    await session.transport.handleRequest(req, res, parsedBody);
                    return;
                }
                // 未知/已过期的 session → 404，让客户端按规范重新 initialize
                res.statusCode = 404;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({
                    jsonrpc: '2.0',
                    error: { code: -32001, message: 'Session not found' },
                    id: null
                }));
                return;
            }
            // 2) 无 session id 且是 initialize → 新建会话
            if (body?.method === 'initialize') {
                try {
                    await this.createHttpSession(req, res, parsedBody);
                }
                catch (e) {
                    logger.error('创建 HTTP 会话失败:', e);
                    if (!res.headersSent) {
                        res.statusCode = 500;
                        res.end('Failed to create MCP session');
                    }
                }
                return;
            }
            // 3) 其他无 session 请求 → 400
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({
                jsonrpc: '2.0',
                error: { code: -32000, message: 'Bad Request: missing mcp-session-id' },
                id: null
            }));
        });
        logger.info('HTTP 多会话模式已就绪（等待客户端 initialize）');
    }
    /**
     * 为一个新客户端建立独立会话（独享 McpServer 实例 + transport + 心跳）
     */
    async createHttpSession(req, res, parsedBody) {
        const server = this.createServerInstance();
        const session = {
            server,
            transport: null,
            heartbeatTimer: null,
            heartbeatFailures: 0,
            createdAt: Date.now()
        };
        // 只有 http 模式才用得到这个传输层：stdio 模式（Cursor 默认）不加载它
        const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (sessionId) => {
                this.httpSessions.set(sessionId, session);
                this.startSessionHeartbeat(sessionId, session);
                logger.info(`新 MCP 会话已建立: ${sessionId}（当前并发会话数: ${this.httpSessions.size}）`);
            }
        });
        session.transport = transport;
        transport.onerror = (error) => {
            logger.error(`MCP HTTP 传输错误 (session=${transport.sessionId}):`, error);
        };
        transport.onclose = () => {
            const sid = transport.sessionId;
            if (sid && this.httpSessions.has(sid)) {
                logger.info(`MCP 会话已关闭: ${sid}`);
                this.destroyHttpSession(sid, false);
            }
        };
        // SDK 的 StreamableHTTPServerTransport 和 Transport 接口在 exactOptionalPropertyTypes 下有 onclose 可选性不一致
        await server.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
    }
    /**
     * 销毁一个 HTTP 会话（停心跳、移出 map、关 transport）
     */
    destroyHttpSession(sessionId, closeTransport = true) {
        const session = this.httpSessions.get(sessionId);
        if (!session) {
            return;
        }
        this.httpSessions.delete(sessionId);
        if (session.heartbeatTimer) {
            clearInterval(session.heartbeatTimer);
            session.heartbeatTimer = null;
        }
        if (closeTransport) {
            session.transport.close().catch(e => {
                logger.warn(`关闭会话 ${sessionId} 的 transport 出错:`, e);
            });
        }
        logger.info(`会话已销毁: ${sessionId}（剩余并发会话数: ${this.httpSessions.size}）`);
    }
    /**
     * 每个会话独立心跳，连续失败只销毁自己，不影响其他会话
     */
    startSessionHeartbeat(sessionId, session) {
        session.heartbeatTimer = setInterval(async () => {
            if (!this.httpSessions.has(sessionId)) {
                if (session.heartbeatTimer) {
                    clearInterval(session.heartbeatTimer);
                    session.heartbeatTimer = null;
                }
                return;
            }
            try {
                await session.server.server.ping();
                if (session.heartbeatFailures > 0) {
                    logger.info(`会话 ${sessionId} 心跳恢复（之前失败 ${session.heartbeatFailures} 次）`);
                }
                session.heartbeatFailures = 0;
            }
            catch (error) {
                session.heartbeatFailures++;
                logger.warn(`会话 ${sessionId} 心跳失败 ${session.heartbeatFailures}/${HEARTBEAT_MAX_FAILURES}: ${error instanceof Error ? error.message : String(error)}`);
                if (session.heartbeatFailures >= HEARTBEAT_MAX_FAILURES) {
                    logger.error(`会话 ${sessionId} 连续 ${HEARTBEAT_MAX_FAILURES} 次心跳失败，销毁该会话`);
                    this.destroyHttpSession(sessionId);
                }
            }
        }, HEARTBEAT_INTERVAL_MS);
    }
    /**
     * 仅启动Web模式
     */
    async startWebOnly() {
        this.embedded = true;
        try {
            logger.info('正在启动Web模式...');
            // 仅启动Web服务器
            await (await this.loadWebServer()).start();
            this.isRunning = true;
            logger.info('Web服务器启动成功');
            // 保持进程运行
            process.stdin.resume();
        }
        catch (error) {
            logger.error('Web服务器启动失败:', error);
            throw new MCPError('Failed to start web server', 'WEB_SERVER_START_ERROR', error);
        }
    }
    /**
     * 启动心跳保活
     *
     * 设计要点：
     * 1. 用 ping() 请求（server→client→server 双向 JSON-RPC）代替单向 notification
     *    —— Cursor 2026 V2 FSM 只把双向流量算作活跃信号，单向 log 不重置 idle timer
     * 2. 不 .unref() —— 保持 event loop 活跃，防止 Node 进程在无活跃句柄时退出
     * 3. 连续失败 HEARTBEAT_MAX_FAILURES 次则标记 transport 异常
     */
    startHeartbeat() {
        this.stopHeartbeat();
        this.heartbeatFailures = 0;
        this.heartbeatTimer = setInterval(async () => {
            if (!this.isRunning) {
                this.stopHeartbeat();
                return;
            }
            try {
                await this.mcpServer.server.ping();
                if (this.heartbeatFailures > 0) {
                    logger.info(`心跳恢复（之前失败 ${this.heartbeatFailures} 次）`);
                }
                this.heartbeatFailures = 0;
            }
            catch (error) {
                this.heartbeatFailures++;
                logger.warn(`心跳失败 ${this.heartbeatFailures}/${HEARTBEAT_MAX_FAILURES}: ${error instanceof Error ? error.message : String(error)}`);
                if (this.heartbeatFailures >= HEARTBEAT_MAX_FAILURES) {
                    logger.error(`连续 ${HEARTBEAT_MAX_FAILURES} 次心跳失败，transport 可能已断开`);
                    this.stopHeartbeat();
                }
            }
        }, HEARTBEAT_INTERVAL_MS);
        // 注意：故意不调用 unref()，保持进程 event loop 活跃
    }
    /**
     * 停止心跳
     */
    stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }
    /**
     * 停止服务器
     */
    async stop() {
        if (!this.isRunning) {
            return;
        }
        try {
            logger.info('正在停止服务器...');
            this.stopHeartbeat();
            // 销毁所有 HTTP 会话（如果存在）
            for (const sessionId of [...this.httpSessions.keys()]) {
                this.destroyHttpSession(sessionId);
            }
            // 停止Web服务器
            await this.webServer?.stop();
            // 关闭MCP服务器
            if (this.mcpServer) {
                await this.mcpServer.close();
            }
            this.isRunning = false;
            this.isMcpRunning = false;
            logger.info('服务器已停止');
        }
        catch (error) {
            logger.error('停止服务器时出错:', error);
            throw new MCPError('Failed to stop server', 'SERVER_STOP_ERROR', error);
        }
    }
    /**
     * 获取服务器状态
     */
    getStatus() {
        const webRunning = this.webServer?.isRunning() ?? false;
        return {
            running: this.isRunning,
            webRunning,
            webPort: webRunning ? this.webServer?.getPort() : undefined,
            mcpRunning: this.isMcpRunning
        };
    }
}
