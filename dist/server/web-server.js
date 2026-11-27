/**
 * MCP Feedback Collector - Web服务器实现
 */
import express from 'express';
import { createServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import path from 'path';
import { fileURLToPath } from 'url';
import { MCPError } from '../types/index.js';
import { logger } from '../utils/logger.js';
import { PortManager } from '../utils/port-manager.js';
import { ImageProcessor } from '../utils/image-processor.js';
import { ImageToTextService } from '../utils/image-to-text-service.js';
import { performanceMonitor } from '../utils/performance-monitor.js';
import { SessionStorage } from '../utils/session-storage.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';
import { MAX_IMAGES_PER_MESSAGE } from '../utils/limits.js';
import { buildQueuedFeedbackText, loadImageData } from '../utils/pending-images.js';
import { waitUntil } from '../utils/wait-until.js';
import { VERSION } from '../index.js';
import { HubService } from './hub/hub-service.js';
import { ConsumedWatcher } from './hub/consumed-watcher.js';
import { ThreadSyncWatcher } from './hub/thread-sync-watcher.js';
import { CursorRunWatcher } from './hub/cursor-run-watcher.js';
import { lookupRunState } from '../utils/cursor-run-state.js';
import { ThreadStore } from './hub/thread-store.js';
import { HEARTBEAT_MS, Liveness } from './hub/liveness.js';
import { ActivityWriter, loadActivity } from './hub/activity-store.js';
import { registerThreadRoutes } from './routes/threads.js';
import { registerPathRoutes } from './routes/paths.js';
/**
 * Web服务器类
 */
export class WebServer {
    app;
    server;
    io;
    config;
    port = 0;
    isServerRunning = false;
    portManager;
    imageProcessor;
    imageToTextService;
    sessionStorage;
    mcpHttpHandler = null;
    // 服务端权威超时：每个会话一个精确定时器（不受浏览器后台节流影响），
    // 连续超时熔断计数也在服务端做（页面刷新不丢）。
    sessionTimers = new Map();
    consecutiveTimeouts = 0;
    static MAX_CONSECUTIVE_TIMEOUTS = 30; // 仅用于旧页面展示，真正的熔断看 FUSE_IDLE_MS
    static RESULT_RETENTION_MS = 10 * 60 * 1000;
    // 有页面在线时，会话到期会静默续期；单个会话最长续期到这个上限，之后才自动待机。
    // 默认 2 小时：必须比熔断线（1 小时）长，否则页面开着也会在半小时就把 AI 叫醒，对话白白多出一次收尾的机会。
    static HARD_CAP_MS = Math.max(5, Math.floor(Number(process.env['MCP_SESSION_HARD_CAP_SECONDS'])) || 7200) * 1000;
    // 熔断：每个对话各自计时，而且只有一个起点：Cursor 干完活、新汇报弹出网页的那一刻开始倒计时（默认 1 小时）；
    // 用户回复并成功发给 Cursor 后倒计时取消（对话进入「AI 工作中」，不再倒计时）；下一次新汇报再重新开始。
    // 页面上的点击 / 打字 / 移动鼠标都不算，续等（"."）也不算，否则倒计时会被反复拉回 60:00。
    static FUSE_IDLE_MS = Math.max(5, Math.floor(Number(process.env['MCP_FUSE_IDLE_SECONDS'])) || 3600) * 1000;
    // 没有对话线程可以单独计时的会话（线程写入失败、没有标题的续等）退回用这个全局起点。
    // 起点会落盘（见 hub/activity-store.ts）：MCP 进程重启不会把所有对话的倒计时一起拉回 60:00。
    lastHumanActivityAt = Date.now();
    // 对话 ID -> 这个对话倒计时的起点（最近一次新汇报 / 回复的时刻，同样落盘）
    threadActivityAt = new Map();
    activityWriter;
    // 自动开页前等旧标签页重连：只在网页服务刚启动后的这段时间内生效，最多等这么久（毫秒）
    static PAGE_RECONNECT_WINDOW_MS = 60 * 1000;
    static PAGE_RECONNECT_GRACE_MS = 12000;
    startedAtMs = 0;
    hub;
    consumedWatcher;
    threadSyncWatcher;
    cursorRunWatcher;
    processKey = `${process.pid}-${Date.now().toString(36)}`;
    // 单次 wait_feedback 最长阻塞秒数，默认 1200（20 分钟）。阻塞期间由 utils/progress-keepalive 每 15 秒发 progress 心跳，
    // 躲过 Cursor 的 120 秒空闲超时；Cursor 自带代码里单次工具调用的总时长上限是 60 分钟，所以最多放到 3300（55 分钟）。
    // 一次挂得越久，模型被迫做「继续还是收尾」决定的次数越少。可用 MCP_MAX_WAIT_SECONDS（1~3300）调整。
    static MAX_WAIT_SECONDS = Math.min(3300, Math.max(1, Math.floor(Number(process.env['MCP_MAX_WAIT_SECONDS'])) || 1200));
    // AI 传的 wait_seconds 比这个小就抬到这个值（默认等于上限：始终挂满）。设成 1 可以恢复由 AI 自己决定。
    static MIN_WAIT_SECONDS = Math.min(WebServer.MAX_WAIT_SECONDS, Math.max(1, Math.floor(Number(process.env['MCP_MIN_WAIT_SECONDS'])) || WebServer.MAX_WAIT_SECONDS));
    // 会话自己的超时下限（秒）：必须比熔断线还长。否则会话在熔断前就到期，AI 会被一条「[待机]」叫醒，白白多一次收尾的机会。
    static get MIN_SESSION_TIMEOUT_SECONDS() {
        return Math.ceil(WebServer.FUSE_IDLE_MS / 1000) + 60;
    }
    constructor(config) {
        this.config = config;
        this.portManager = new PortManager();
        this.imageProcessor = new ImageProcessor({
            maxFileSize: config.maxFileSize,
            maxWidth: 2048,
            maxHeight: 2048
        });
        this.imageToTextService = new ImageToTextService(config);
        this.sessionStorage = new SessionStorage();
        // 创建Express应用
        this.app = express();
        // 创建HTTP服务器
        this.server = createServer(this.app);
        // 创建Socket.IO服务器
        this.io = new SocketIOServer(this.server, {
            cors: {
                origin: config.corsOrigin,
                methods: ['GET', 'POST']
            },
            // 默认 maxHttpBufferSize 仅 1MB，>1MB 的截图走 websocket 会直接断连（"发不出去"）。
            // 提到 100MB，并放宽 ping 超时，避免大图传输期间被误判离线。
            maxHttpBufferSize: 100 * 1024 * 1024,
            pingTimeout: 60000,
            pingInterval: 25000
        });
        // 接着上次的熔断起点算；第一次启动（没有记录）才从现在开始，并马上存下来，之后重启都沿用它
        const savedActivity = loadActivity((id) => !!ThreadStore.get(id));
        if (savedActivity.global !== undefined)
            this.lastHumanActivityAt = savedActivity.global;
        this.threadActivityAt = savedActivity.threads;
        this.activityWriter = new ActivityWriter(() => ({ global: this.lastHumanActivityAt, threads: this.threadActivityAt }));
        if (savedActivity.global === undefined)
            this.activityWriter.schedule();
        this.hub = new HubService((event, payload) => this.io.emit(event, payload), this.processKey, {
            deadlineOf: (threadId) => this.deadlineOf(threadId),
            touch: (threadId) => this.markThreadActivity(threadId)
        });
        // 指令可能被 Cursor 钩子等别的进程取走：定时对账，让网页上的气泡及时变成“AI 已取走”
        this.consumedWatcher = new ConsumedWatcher({
            hasClients: () => (this.io?.engine?.clientsCount ?? 0) > 0,
            onConsumed: (items) => this.hub.recordConsumed(items)
        });
        // 钩子 / 别的进程改了线程状态、AI 不再等了（心跳过期）：定时对账，推给页面
        this.threadSyncWatcher = new ThreadSyncWatcher({
            hasClients: () => (this.io?.engine?.clientsCount ?? 0) > 0,
            sync: () => this.hub.syncExternal()
        });
        // 显示“执行中”的对话，在 Cursor 里是不是早就停了（点了停止 / 对话早结束）：问 Cursor 自己
        this.cursorRunWatcher = new CursorRunWatcher({
            hasClients: () => (this.io?.engine?.clientsCount ?? 0) > 0,
            candidates: () => ThreadStore.list().flatMap((t) => t.status === 'working' && t.conversationId ? [{ id: t.id, conversationId: t.conversationId }] : []),
            probe: (conversationId) => lookupRunState(conversationId),
            onStopped: (threadId) => this.hub.markCursorStopped(threadId)
        });
        this.setupMiddleware();
        this.setupRoutes();
        this.setupSocketHandlers();
        this.setupGracefulShutdown();
    }
    /**
     * 设置优雅退出处理
     */
    setupGracefulShutdown() {
        let isShuttingDown = false;
        // 注册退出信号处理
        const gracefulShutdown = async (signal) => {
            if (isShuttingDown) {
                logger.warn(`已在关闭过程中，忽略 ${signal} 信号`);
                return;
            }
            isShuttingDown = true;
            logger.info(`收到 ${signal} 信号，开始优雅关闭...`);
            try {
                await this.gracefulStop();
                logger.info('优雅关闭完成');
                process.exit(0);
            }
            catch (error) {
                logger.error('优雅关闭失败:', error);
                process.exit(1);
            }
        };
        // 标准退出信号
        process.on('SIGINT', () => gracefulShutdown('SIGINT'));
        process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
        // Windows特有的退出信号
        if (process.platform === 'win32') {
            process.on('SIGBREAK', () => gracefulShutdown('SIGBREAK'));
        }
        // 未捕获的异常
        process.on('uncaughtException', async (error) => {
            if (isShuttingDown)
                return;
            isShuttingDown = true;
            logger.error('未捕获的异常:', error);
            try {
                await this.gracefulStop();
            }
            catch (stopError) {
                logger.error('异常退出时清理失败:', stopError);
            }
            process.exit(1);
        });
        // 未处理的Promise拒绝 - 只记录，不退出
        process.on('unhandledRejection', (reason, promise) => {
            logger.error('未处理的Promise拒绝:', reason);
            logger.debug('Promise:', promise);
            // 不要因为Promise拒绝就退出程序，这在MCP环境中很常见
        });
    }
    /**
     * 设置中间件
     */
    setupMiddleware() {
        // 安全中间件
        this.app.use(helmet({
            contentSecurityPolicy: false // 允许内联脚本
        }));
        // 压缩中间件
        this.app.use(compression());
        // CORS中间件
        this.app.use(cors({
            origin: this.config.corsOrigin,
            credentials: true
        }));
        // JSON解析中间件
        this.app.use(express.json({ limit: '50mb' }));
        this.app.use(express.urlencoded({ extended: true, limit: '50mb' }));
        // 请求日志和性能监控中间件
        this.app.use((req, res, next) => {
            const start = Date.now();
            res.on('finish', () => {
                const duration = Date.now() - start;
                const success = res.statusCode < 400;
                // 记录请求日志
                logger.request(req.method, req.url, res.statusCode, duration);
                // 记录性能指标
                performanceMonitor.recordRequest(duration, success);
                // 记录慢请求
                if (duration > 1000) {
                    logger.warn(`慢请求: ${req.method} ${req.path} - ${duration}ms`);
                }
            });
            next();
        });
    }
    /**
     * 设置路由
     */
    setupRoutes() {
        // 获取当前文件的目录路径（ES模块兼容）
        const __filename = fileURLToPath(import.meta.url);
        const __dirname = path.dirname(__filename);
        const staticPath = path.resolve(__dirname, '../static');
        // 静态文件服务 - 使用绝对路径
        this.app.use(express.static(staticPath));
        // 主页路由
        this.app.get('/', (req, res) => {
            res.sendFile('index.html', { root: staticPath });
        });
        // API配置路由
        this.app.get('/api/config', (req, res) => {
            const enableChat = this.config.enableChat !== false; // 默认启用
            const chatConfig = {
                // 没启用聊天就不要把 key 暴露给浏览器
                api_key: enableChat ? this.config.apiKey || null : null,
                api_base_url: this.config.apiBaseUrl || 'https://api.openai.com/v1',
                model: this.config.defaultModel || 'gpt-4o-mini',
                enable_chat: enableChat,
                max_file_size: this.config.maxFileSize,
                temperature: 0.7,
                max_tokens: 2000
            };
            logger.info('返回聊天配置:', {
                hasApiKey: !!chatConfig.api_key,
                apiBaseUrl: chatConfig.api_base_url,
                model: chatConfig.model,
                enableChat: chatConfig.enable_chat
            });
            res.json(chatConfig);
        });
        // 测试会话创建路由
        this.app.post('/api/test-session', async (req, res) => {
            const { work_summary, timeout_seconds = 300, title } = req.body;
            if (!work_summary) {
                res.status(400).json({ error: '缺少work_summary参数' });
                return;
            }
            // 与真实 MCP 调用走同一条路径（会写入对话线程），只是不自动打开浏览器
            const snapshot = await this.createFeedbackSession(work_summary, timeout_seconds, {
                openPage: false,
                ...(typeof title === 'string' && title ? { title } : {})
            });
            logger.info(`创建测试会话: ${snapshot.session_id}`);
            res.json({
                success: true,
                session_id: snapshot.session_id,
                feedback_url: snapshot.feedback_url
            });
        });
        // 聊天页的对话线程接口
        registerThreadRoutes(this.app, this.hub, (threadId) => this.markHumanActivity(threadId), (images) => this.imageProcessor.processImages(images));
        // 文件 / 文件夹路径附件：核对路径、弹系统选择框（只允许本机调用）
        registerPathRoutes(this.app);
        // 版本信息API
        this.app.get('/api/version', (req, res) => {
            res.json({
                version: VERSION,
                timestamp: new Date().toISOString()
            });
        });
        // 健康检查路由
        this.app.get('/health', (req, res) => {
            res.json({
                status: 'healthy',
                timestamp: new Date().toISOString(),
                version: VERSION,
                uptime: process.uptime(),
                memory: process.memoryUsage(),
                active_sessions: this.sessionStorage.getSessionCount()
            });
        });
        // 性能监控路由
        this.app.get('/api/metrics', (req, res) => {
            const metrics = performanceMonitor.getMetrics();
            res.json(metrics);
        });
        // 性能报告路由
        this.app.get('/api/performance-report', (req, res) => {
            const report = performanceMonitor.getFormattedReport();
            res.type('text/plain').send(report);
        });
        // ========== 临时指令（pending instructions）======================
        // 用户可以在 Web UI 上插入“临时任务”，agent 在 collect_feedback 之前会先取走。
        // 设计：FIFO + 取出即删 + 历史保留 24h
        // ===============================================================
        // 列出当前 pending（仅供 UI 展示）
        this.app.get('/api/pending-instructions', (req, res) => {
            try {
                res.json({ success: true, instructions: PendingInstructionStore.list() });
            }
            catch (e) {
                res.status(500).json({ success: false, error: e.message });
            }
        });
        // 列出最近 24h 已被消费的（用户回查 agent 是否真的做了）
        this.app.get('/api/pending-instructions/history', (req, res) => {
            try {
                res.json({ success: true, history: PendingInstructionStore.history() });
            }
            catch (e) {
                res.status(500).json({ success: false, error: e.message });
            }
        });
        // 添加一条临时指令
        this.app.post('/api/pending-instructions', (req, res) => {
            try {
                const { content } = req.body || {};
                if (!content || typeof content !== 'string' || !content.trim()) {
                    res.status(400).json({ success: false, error: 'content is required' });
                    return;
                }
                const inst = PendingInstructionStore.add(content);
                logger.info(`新临时指令插入: id=${inst.id} len=${inst.content.length}`);
                res.json({
                    success: true,
                    instruction: inst,
                    pendingCount: PendingInstructionStore.list().length,
                });
            }
            catch (e) {
                res.status(500).json({ success: false, error: e.message });
            }
        });
        // 取消一条 pending（用户插错了想删）
        this.app.delete('/api/pending-instructions/:id', (req, res) => {
            try {
                const ok = PendingInstructionStore.cancel(req.params.id);
                res.json({ success: ok });
            }
            catch (e) {
                res.status(500).json({ success: false, error: e.message });
            }
        });
        // 一键清空 pending（不动 history）
        this.app.delete('/api/pending-instructions', (req, res) => {
            try {
                const n = PendingInstructionStore.clearPending();
                res.json({ success: true, cleared: n });
            }
            catch (e) {
                res.status(500).json({ success: false, error: e.message });
            }
        });
        // 图片转文字API
        this.app.post('/api/convert-images', async (req, res) => {
            try {
                const { images } = req.body;
                if (!images || !Array.isArray(images) || images.length === 0) {
                    res.status(400).json({
                        success: false,
                        error: '请提供要转换的图片数据'
                    });
                    return;
                }
                // 检查功能是否启用
                if (!this.imageToTextService.isEnabled()) {
                    res.status(400).json({
                        success: false,
                        error: '图片转文字功能未启用或API密钥未配置'
                    });
                    return;
                }
                logger.info(`开始转换 ${images.length} 张图片为文字`);
                // 批量转换图片
                const descriptions = await this.imageToTextService.convertMultipleImages(images);
                logger.info(`图片转文字完成，共转换 ${descriptions.length} 张图片`);
                res.json({
                    success: true,
                    descriptions
                });
            }
            catch (error) {
                logger.error('图片转文字API错误:', error);
                res.status(500).json({
                    success: false,
                    error: error instanceof Error ? error.message : '图片转文字处理失败'
                });
            }
        });
        // MCP Streamable HTTP 端点（Cursor 通过 url 模式连接时使用）
        // 注意：此路由必须在所有 body-parser 之后、错误处理之前
        // 支持 GET/POST/DELETE 三种方法（SDK StreamableHTTPServerTransport 规范）
        const mcpRouteHandler = async (req, res) => {
            if (!this.mcpHttpHandler) {
                res.status(503).json({ error: 'MCP HTTP transport not attached' });
                return;
            }
            try {
                // req.body 已被 express.json() 解析过，传给 SDK 避免重复读流
                await this.mcpHttpHandler(req, res, req.body);
            }
            catch (error) {
                logger.error('MCP HTTP 路由处理错误:', error);
                if (!res.headersSent) {
                    res.status(500).json({ error: 'Internal MCP transport error' });
                }
            }
        };
        this.app.all('/mcp', mcpRouteHandler);
        // 错误处理中间件
        this.app.use((error, req, res, next) => {
            logger.error('Express错误:', error);
            res.status(500).json({
                error: 'Internal Server Error',
                message: error.message
            });
        });
    }
    /**
     * 注入 MCP HTTP transport handler（由 mcp-server.ts 在启动 HTTP 模式时调用）
     */
    attachMcpTransport(handler) {
        this.mcpHttpHandler = handler;
        logger.info('MCP HTTP /mcp 路由已注入');
    }
    /**
     * 解绑 MCP HTTP transport
     */
    detachMcpTransport() {
        this.mcpHttpHandler = null;
    }
    /**
     * 设置Socket.IO事件处理
     */
    setupSocketHandlers() {
        this.io.on('connection', (socket) => {
            logger.socket('connect', socket.id);
            logger.info(`新的WebSocket连接: ${socket.id}`);
            // 记录WebSocket连接
            performanceMonitor.recordWebSocketConnection();
            // 测试消息处理
            socket.on('test_message', (data) => {
                logger.socket('test_message', socket.id, data);
                socket.emit('test_response', { message: 'Test message received!', timestamp: Date.now() });
            });
            // 处理会话请求（固定URL模式）
            socket.on('request_session', () => {
                logger.socket('request_session', socket.id);
                // 查找最新的活跃会话
                const activeSessions = this.sessionStorage.getAllSessions();
                let latestSession = null;
                for (const [sessionId, session] of activeSessions) {
                    if (session.status && session.status !== 'waiting')
                        continue;
                    if (!latestSession || session.startTime > latestSession.session.startTime) {
                        latestSession = { sessionId, session };
                    }
                }
                if (latestSession) {
                    // 有活跃会话，分配给客户端
                    // 计时锚点是 session.startTime（MCP 调用时刻），不是客户端接入时刻
                    const elapsed = Date.now() - latestSession.session.startTime;
                    const remaining = Math.max(5000, latestSession.session.timeout - elapsed);
                    logger.info(`为客户端 ${socket.id} 分配会话: ${latestSession.sessionId}，剩余 ${Math.round(remaining / 1000)}s (已过 ${Math.round(elapsed / 1000)}s)`);
                    socket.emit('session_assigned', {
                        session_id: latestSession.sessionId,
                        work_summary: latestSession.session.workSummary,
                        timeout: remaining, // 剩余时间（毫秒）
                        total_timeout: latestSession.session.timeout, // 原始设定总时长
                        elapsed_ms: elapsed, // 已经过去的时间
                        deadline: latestSession.session.startTime + latestSession.session.timeout // 绝对截止时间戳（服务端权威）
                    });
                }
                else {
                    // 无活跃会话
                    logger.info(`客户端 ${socket.id} 请求会话，但无活跃会话`);
                    socket.emit('no_active_session', {
                        message: '当前无活跃的反馈会话'
                    });
                }
            });
            // 处理最新工作汇报请求
            socket.on('request_latest_summary', () => {
                logger.socket('request_latest_summary', socket.id);
                // 查找最新的活跃会话
                const activeSessions = this.sessionStorage.getAllSessions();
                let latestSession = null;
                for (const [sessionId, session] of activeSessions) {
                    if (session.status && session.status !== 'waiting')
                        continue;
                    if (!latestSession || session.startTime > latestSession.session.startTime) {
                        latestSession = { sessionId, session };
                    }
                }
                if (latestSession && latestSession.session.workSummary) {
                    // 找到最新的工作汇报
                    logger.info(`为客户端 ${socket.id} 返回最新工作汇报`);
                    socket.emit('latest_summary_response', {
                        success: true,
                        work_summary: latestSession.session.workSummary,
                        session_id: latestSession.sessionId,
                        timestamp: latestSession.session.startTime,
                        deadline: latestSession.session.startTime + latestSession.session.timeout
                    });
                }
                else {
                    // 没有找到工作汇报
                    logger.info(`客户端 ${socket.id} 请求最新工作汇报，但未找到`);
                    socket.emit('latest_summary_response', {
                        success: false,
                        message: '暂无最新工作汇报，请等待AI调用collect_feedback工具函数'
                    });
                }
            });
            // 获取工作汇报数据
            socket.on('get_work_summary', (data) => {
                logger.socket('get_work_summary', socket.id, data);
                const session = this.sessionStorage.getSession(data.feedback_session_id);
                if (session) {
                    socket.emit('work_summary_data', {
                        work_summary: session.workSummary
                    });
                }
                else {
                    socket.emit('feedback_error', {
                        error: '会话不存在或已过期'
                    });
                }
            });
            // 保活：用户仍在页面但暂时无操作，重置 session 超时
            socket.on('keep_alive', (data) => {
                logger.socket('keep_alive', socket.id, data);
                const session = this.sessionStorage.getSession(data.sessionId);
                if (session && (!session.status || session.status === 'waiting')) {
                    session.startTime = Date.now();
                    this.sessionStorage.updateSession(data.sessionId, { startTime: session.startTime });
                    // 服务端权威定时器同步重置
                    this.armSessionTimer(data.sessionId, session.timeout);
                    logger.info(`会话 ${data.sessionId} 已保活，超时重置`);
                    socket.emit('keep_alive_ack', { success: true, sessionId: data.sessionId, deadline: session.startTime + session.timeout });
                }
                else {
                    socket.emit('keep_alive_ack', { success: false, message: '会话不存在或已过期' });
                }
            });
            // 注意：页面上的点击 / 打字 / 鼠标移动不会重置熔断倒计时，所以这里没有 user_activity 事件；
            // 旧版页面如果还在发，socket.io 没有监听器就直接丢掉。
            // 提交反馈
            socket.on('submit_feedback', async (data) => {
                logger.socket('submit_feedback', socket.id, {
                    sessionId: data.sessionId,
                    textLength: data.text?.length || 0,
                    imageCount: data.images?.length || 0
                });
                await this.handleFeedbackSubmission(socket, data);
            });
            // 断开连接
            socket.on('disconnect', (reason) => {
                logger.socket('disconnect', socket.id, { reason });
                logger.info(`WebSocket连接断开: ${socket.id}, 原因: ${reason}`);
                // 记录WebSocket断开连接
                performanceMonitor.recordWebSocketDisconnection();
            });
        });
    }
    /**
     * 处理反馈提交
     */
    async handleFeedbackSubmission(socket, feedbackData) {
        const session = this.sessionStorage.getSession(feedbackData.sessionId);
        if ((feedbackData.images?.length ?? 0) > MAX_IMAGES_PER_MESSAGE) {
            socket.emit('feedback_error', { error: `最多只能发送 ${MAX_IMAGES_PER_MESSAGE} 张图片` });
            return;
        }
        // 聊天页兜底：会话已不存在/已结束时，回复（含图片）自动转成排队指令，AI 下次检查时会取走，不会丢。
        if ((!session || (session.status && session.status !== 'waiting')) && feedbackData.threadId) {
            await this.queueAsPending(socket, feedbackData);
            return;
        }
        if (!session) {
            socket.emit('feedback_error', {
                error: '会话不存在或已过期'
            });
            return;
        }
        if (session.status && session.status !== 'waiting') {
            socket.emit('feedback_error', {
                error: session.status === 'completed' ? '该会话已经提交过反馈' : '该会话已结束，无法继续提交'
            });
            return;
        }
        try {
            if (!feedbackData.text && (!feedbackData.images || feedbackData.images.length === 0)) {
                socket.emit('feedback_error', {
                    error: '请提供文字反馈或上传图片'
                });
                return;
            }
            let processedFeedback = { ...feedbackData };
            if (feedbackData.images && feedbackData.images.length > 0) {
                logger.info(`开始处理 ${feedbackData.images.length} 张图片...`);
                try {
                    const processedImages = await this.imageProcessor.processImages(feedbackData.images);
                    processedFeedback.images = processedImages;
                    const stats = this.imageProcessor.getImageStats(processedImages);
                    logger.info(`图片处理完成: ${stats.totalCount} 张图片, 总大小: ${(stats.totalSize / 1024 / 1024).toFixed(2)}MB`);
                }
                catch (error) {
                    logger.error('图片处理失败:', error);
                    socket.emit('feedback_error', {
                        error: `图片处理失败: ${error instanceof Error ? error.message : '未知错误'}`
                    });
                    return;
                }
            }
            session.feedback.push(processedFeedback);
            session.status = 'completed';
            session.completedAt = Date.now();
            session.resultExpiresAt = session.completedAt + WebServer.RESULT_RETENTION_MS;
            this.sessionStorage.updateSession(feedbackData.sessionId, {
                feedback: session.feedback,
                status: session.status,
                completedAt: session.completedAt,
                resultExpiresAt: session.resultExpiresAt
            });
            this.clearSessionTimer(feedbackData.sessionId);
            this.markHumanActivity(session.threadId);
            this.sessionStorage.notifyWaiters(feedbackData.sessionId);
            if (session.threadId) {
                try {
                    this.hub.recordUserReply({
                        threadId: session.threadId,
                        sessionId: feedbackData.sessionId,
                        text: processedFeedback.text ?? '',
                        images: processedFeedback.images,
                        end: feedbackData.endConversation
                    });
                }
                catch (error) {
                    logger.warn('记录对话消息失败（不影响反馈送达）:', error);
                }
            }
            socket.emit('feedback_submitted', {
                success: true,
                message: '反馈提交成功',
                shouldCloseAfterSubmit: feedbackData.shouldCloseAfterSubmit || false
            });
            // 兼容旧版直接等待 Promise 的调用者，但不再删除会话，便于 poll 查询。
            if (session.resolve) {
                session.resolve(session.feedback);
                delete session.resolve;
            }
        }
        catch (error) {
            logger.error('处理反馈提交时出错:', error);
            socket.emit('feedback_error', {
                error: '服务器处理错误，请稍后重试'
            });
        }
    }
    /**
     * 装载/重置某会话的服务端权威超时定时器
     */
    armSessionTimer(sessionId, timeoutMs) {
        this.clearSessionTimer(sessionId);
        const timer = setTimeout(() => this.handleSessionTimeout(sessionId), timeoutMs);
        this.sessionTimers.set(sessionId, timer);
    }
    /** 这个对话倒计时的起点：它自己最近一次新汇报 / 回复的时刻；没有线程可计时的会话才退回全局起点 */
    activityOf(threadId) {
        const own = threadId ? this.threadActivityAt.get(threadId) : undefined;
        return own ?? this.lastHumanActivityAt;
    }
    /** 这个对话无人响应、会被熔断结束的时刻 */
    deadlineOf(threadId) {
        return this.activityOf(threadId) + WebServer.FUSE_IDLE_MS;
    }
    markThreadActivity(threadId) {
        this.threadActivityAt.set(threadId, Date.now());
        this.activityWriter.schedule();
    }
    /** 定时器间隔不超过「距熔断线还剩多久」，保证熔断准点触发，而不是等下一个续期周期 */
    nextTimerMs(timeoutMs, threadId) {
        const untilFuse = WebServer.FUSE_IDLE_MS - (Date.now() - this.activityOf(threadId));
        return Math.min(timeoutMs, Math.max(1000, untilFuse));
    }
    clearSessionTimer(sessionId) {
        const t = this.sessionTimers.get(sessionId);
        if (t) {
            clearTimeout(t);
            this.sessionTimers.delete(sessionId);
        }
    }
    /**
     * 服务端超时处理：把等待中的会话转换为可轮询的 timed_out 状态。
     */
    handleSessionTimeout(sessionId) {
        this.clearSessionTimer(sessionId);
        const session = this.sessionStorage.getAllSessions().get(sessionId);
        if (!session || (session.status && session.status !== 'waiting'))
            return;
        const now = Date.now();
        // 熔断按“从汇报弹出页面起，网页上累计无任何操作的时间”判断：新汇报重置起点，
        // 页面上的点击/输入/滚动等活动也会重置；待机续等不算活动。
        // 必须先于静默续期检查，否则页面一直开着时，要等到续期上限才轮得到熔断检查。
        const idleMs = now - this.activityOf(session.threadId);
        const fused = idleMs >= WebServer.FUSE_IDLE_MS;
        // 有页面在线且没到熔断线：静默续期，不打扰用户、不消耗 AI 的调用次数（到硬上限为止）。
        const pageOnline = this.io.sockets.sockets.size > 0;
        const createdAt = session.createdAt ?? session.startTime;
        if (!fused && pageOnline && now - createdAt < WebServer.HARD_CAP_MS) {
            session.startTime = now;
            this.sessionStorage.updateSession(sessionId, { startTime: now });
            this.armSessionTimer(sessionId, this.nextTimerMs(session.timeout, session.threadId));
            logger.debug(`会话 ${sessionId} 到期但页面在线，已静默续期`);
            return;
        }
        this.consecutiveTimeouts++;
        const idleMinutes = Math.max(1, Math.round(idleMs / 60000));
        const text = fused
            ? '用户长时间未响应，任务结束。请终止会话，不要再调用 feedback 工具。'
            : `[待机] 用户暂未回复（已累计约 ${idleMinutes} 分钟）。不要修改任何文件，不要重写汇报；如需继续等待，请直接再次调用 collect_feedback，work_summary 只填 "."（title 保持不变）。`;
        const busyFeedback = {
            text,
            images: [],
            timestamp: now,
            sessionId
        };
        session.feedback = [busyFeedback];
        session.status = 'timed_out';
        session.completedAt = now;
        session.resultExpiresAt = now + WebServer.RESULT_RETENTION_MS;
        this.sessionStorage.updateSession(sessionId, {
            feedback: session.feedback,
            status: session.status,
            completedAt: session.completedAt,
            resultExpiresAt: session.resultExpiresAt
        });
        this.sessionStorage.notifyWaiters(sessionId);
        logger.info(`会话 ${sessionId} 服务端超时（累计无操作约 ${idleMinutes} 分钟${fused ? '，熔断' : ''}），状态已保存供 poll 查询`);
        this.io.emit('session_timed_out', {
            session_id: sessionId,
            fused,
            count: this.consecutiveTimeouts,
            max: WebServer.MAX_CONSECUTIVE_TIMEOUTS
        });
        if (session.threadId) {
            try {
                this.hub.recordTimeout({ threadId: session.threadId, fused, idleMinutes });
            }
            catch (error) {
                logger.warn('记录超时消息失败:', error);
            }
        }
        if (session.resolve) {
            session.resolve([busyFeedback]);
            delete session.resolve;
        }
        if (fused) {
            // 熔断通知已发出；重置计时，避免 AI 若仍重试时立刻再次熔断
            this.markHumanActivity(session.threadId);
        }
    }
    /** 用户有了任何操作（回复/排队）：重置熔断计时。带 threadId 只算这个对话，不带的算所有对话 */
    markHumanActivity(threadId) {
        if (threadId)
            this.markThreadActivity(threadId);
        else {
            this.lastHumanActivityAt = Date.now();
            this.activityWriter.schedule();
        }
        this.consecutiveTimeouts = 0;
    }
    /** AI 通过 check_pending_instructions 取走指令后调用：把聊天页里的排队气泡标记为已送达 */
    onInstructionsConsumed(items) {
        try {
            this.consumedWatcher.markSeen(items);
            this.hub.recordConsumed(items);
        }
        catch (error) {
            logger.warn('更新排队指令状态失败:', error);
        }
    }
    /** 会话已结束时收到聊天页的回复：存为排队指令（图片先存进对话目录，随指令一起排队） */
    async queueAsPending(socket, feedbackData) {
        const text = (feedbackData.text || '').trim();
        const rawImages = feedbackData.images ?? [];
        if (!text && !rawImages.length) {
            socket.emit('feedback_error', { error: '内容不能为空' });
            return;
        }
        const threadId = feedbackData.threadId;
        try {
            let images;
            if (rawImages.length) {
                const processed = await this.imageProcessor.processImages(rawImages);
                images = ThreadStore.saveImages(threadId, `up-${this.generateSessionId()}`, processed);
            }
            this.hub.queueInstruction({ threadId, text, images });
            this.hub.markWorking(threadId); // 没有存活的等待会话，线程不应再显示“等你回复”
            this.markHumanActivity(threadId);
            socket.emit('feedback_submitted', { success: true, queued: true, message: 'AI 没有在等待，已作为排队指令保存' });
        }
        catch (error) {
            logger.warn('回复转排队指令失败:', error);
            socket.emit('feedback_error', { error: '排队失败，请稍后重试' });
        }
    }
    /** AI 新开会话（汇报或续等）时，如果用户已排队了指令，直接作为结果送达 */
    completeSessionWithQueued(sessionId, session, taken) {
        const now = Date.now();
        // 排队时带的图片作为真正的图片结果送达（和用户直接回复时一样）
        session.feedback = [{ text: buildQueuedFeedbackText(taken), images: loadImageData(taken), timestamp: now, sessionId }];
        session.status = 'completed';
        session.completedAt = now;
        session.resultExpiresAt = now + WebServer.RESULT_RETENTION_MS;
        this.sessionStorage.updateSession(sessionId, {
            feedback: session.feedback,
            status: session.status,
            completedAt: session.completedAt,
            resultExpiresAt: session.resultExpiresAt
        });
        this.clearSessionTimer(sessionId);
        this.sessionStorage.notifyWaiters(sessionId);
        this.onInstructionsConsumed(taken);
        if (session.threadId)
            this.hub.markWorking(session.threadId);
    }
    /** work_summary 只是 "." 之类的占位符：表示 AI 在续等，而不是发了一份新汇报 */
    static isStandbySummary(text) {
        const t = (text || '').trim();
        return t === '(等待中)' || /^[.。·…_\s-]{1,8}$/.test(t);
    }
    /**
     * 创建反馈会话，立即返回句柄，不在 MCP 请求中等待浏览器回复。
     */
    async createFeedbackSession(workSummary, timeoutSeconds, opts = {}) {
        if (!this.isServerRunning) {
            await this.start();
        }
        const sessionId = this.generateSessionId();
        const now = Date.now();
        const timeoutMs = Math.max(10, timeoutSeconds) * 1000;
        const session = {
            workSummary,
            feedback: [],
            createdAt: now,
            startTime: now,
            timeout: timeoutMs,
            status: 'waiting'
        };
        // “续等”：AI 因待机提示重新调用，work_summary 只是个占位符，不当作新汇报
        const standby = WebServer.isStandbySummary(workSummary);
        this.sessionStorage.createSession(sessionId, session);
        performanceMonitor.recordSessionCreated();
        try {
            // 新汇报弹出页面的这一刻，这个对话才开始计「无人操作」的熔断时间（在 attachSession 里重置）：
            // Cursor 之前干了多久活都不该算进去。续等（"."）不重置，否则 AI 一直续等就永远熔断不了。
            session.threadId = this.hub.attachSession({
                sessionId,
                workSummary,
                title: opts.title,
                standby,
                conversationId: opts.conversationId,
                chatName: opts.chatName
            }).id;
        }
        catch (error) {
            logger.warn('写入对话线程失败（不影响反馈流程）:', error);
        }
        // 没有对话线程可以单独计时时，退回全局计时
        if (!standby && !session.threadId)
            this.lastHumanActivityAt = now;
        this.armSessionTimer(sessionId, this.nextTimerMs(timeoutMs, session.threadId));
        const feedbackUrl = this.generateFeedbackUrl();
        logger.info(`创建异步反馈会话: ${sessionId}, 超时: ${timeoutSeconds}秒${standby ? '（续等）' : ''}`);
        logger.mcpFeedbackPageCreated(sessionId, feedbackUrl, timeoutSeconds);
        const snapshotNow = () => {
            const s = this.buildFeedbackSnapshot(sessionId, session);
            s.feedback_url = feedbackUrl;
            return s;
        };
        // 用户在 AI 工作期间排过队的指令：无论是续等还是真汇报，都立即随这次会话送达。
        // 只处理续等会漏掉一种情况——AI 刚检查完指令、还没发汇报时用户排了队，指令就会一直卡在“排队中”。
        const taken = PendingInstructionStore.consumeAll();
        if (taken.length > 0) {
            this.completeSessionWithQueued(sessionId, session, taken);
            return snapshotNow();
        }
        // 续等不需要再次弹出页面；浏览器打开失败不会阻塞 MCP 调用，失败状态仍可通过 wait/poll 读取。
        if (standby || opts.openPage === false) {
            return snapshotNow();
        }
        void this.openFeedbackPage().catch(error => {
            logger.error('打开反馈页面失败:', error);
            const current = this.sessionStorage.getSession(sessionId);
            if (!current || current.status !== 'waiting')
                return;
            current.status = 'error';
            current.error = error instanceof Error ? error.message : '无法打开反馈页面';
            current.completedAt = Date.now();
            current.resultExpiresAt = current.completedAt + WebServer.RESULT_RETENTION_MS;
            this.clearSessionTimer(sessionId);
            this.sessionStorage.updateSession(sessionId, {
                status: current.status,
                error: current.error,
                completedAt: current.completedAt,
                resultExpiresAt: current.resultExpiresAt
            });
            this.sessionStorage.notifyWaiters(sessionId);
        });
        const snapshot = this.buildFeedbackSnapshot(sessionId, session);
        snapshot.feedback_url = feedbackUrl;
        return snapshot;
    }
    /**
     * 最多阻塞 waitSeconds 秒（不超过 MAX_WAIT_SECONDS）；调用方负责在阻塞期间发 progress 心跳。
     *
     * 阻塞期间会给这个对话持续打「AI 还在等」的心跳；signal 被取消（Cursor 里点了停止 / 关了对话）
     * 就立刻收口，并记下“被取消”——一小段缓冲后网页就会知道这个对话已经没人在等了。
     */
    async waitForFeedback(sessionId, waitSeconds = WebServer.MAX_WAIT_SECONDS, signal) {
        const initial = this.pollFeedback(sessionId);
        if (initial.status !== 'waiting')
            return initial;
        const session = this.sessionStorage.getSession(sessionId);
        if (!session || session.status !== 'waiting')
            return this.pollFeedback(sessionId);
        const waitMs = Math.min(Math.max(1, Math.floor(waitSeconds)) * 1000, WebServer.MAX_WAIT_SECONDS * 1000);
        const threadId = session.threadId;
        const beat = (state) => {
            if (threadId)
                Liveness.beat(threadId, state);
        };
        return new Promise((resolve) => {
            let settled = false;
            let aborted = false;
            let timer = null;
            let heartbeat = null;
            const onAbort = () => {
                aborted = true;
                finish();
            };
            const finish = () => {
                if (settled)
                    return;
                settled = true;
                if (timer)
                    clearTimeout(timer);
                if (heartbeat)
                    clearInterval(heartbeat);
                signal?.removeEventListener('abort', onAbort);
                if (session.waiters) {
                    const index = session.waiters.indexOf(finish);
                    if (index >= 0)
                        session.waiters.splice(index, 1);
                }
                // 正常返回：AI 马上会再来等（idle 留出思考时间）；被取消：多半是用户点了停止
                beat(aborted ? 'aborted' : 'idle');
                resolve(this.pollFeedback(sessionId));
            };
            if (signal?.aborted) {
                aborted = true;
                finish();
                return;
            }
            session.waiters ??= [];
            session.waiters.push(finish);
            // 避免注册等待者和状态变化之间的竞态。
            if (session.status !== 'waiting') {
                finish();
                return;
            }
            beat('waiting');
            heartbeat = setInterval(() => beat('waiting'), HEARTBEAT_MS);
            heartbeat.unref?.();
            signal?.addEventListener('abort', onAbort, { once: true });
            timer = setTimeout(finish, waitMs);
        });
    }
    /** AI 查询了会话（poll_feedback）：它还活着，只是没在阻塞等，给这个对话续一次心跳 */
    touchSessionAlive(sessionId) {
        const session = this.sessionStorage.getSession(sessionId);
        if (session?.threadId && session.status === 'waiting')
            Liveness.beat(session.threadId, 'idle');
    }
    /** AI 已经拿到了这个会话里用户的回复：在对话记录里标记「已取走」（失败不影响送达） */
    markReplyDelivered(sessionId) {
        try {
            const threadId = this.sessionStorage.getSession(sessionId)?.threadId;
            if (threadId)
                this.hub.recordReplyDelivered(threadId, sessionId);
        }
        catch (error) {
            logger.warn('标记回复已取走失败（不影响送达）:', error);
        }
    }
    /**
     * 立即读取会话状态；若刚好越过 deadline，则主动执行一次超时收口。
     */
    pollFeedback(sessionId) {
        const session = this.sessionStorage.getSession(sessionId);
        if (!session) {
            return {
                session_id: sessionId,
                status: 'not_found',
                feedback: [],
                message: '会话不存在，可能已过期或服务已重启'
            };
        }
        if ((session.status ?? 'waiting') === 'waiting' && Date.now() >= session.startTime + session.timeout) {
            this.handleSessionTimeout(sessionId);
        }
        const current = this.sessionStorage.getSession(sessionId);
        return current
            ? this.buildFeedbackSnapshot(sessionId, current)
            : {
                session_id: sessionId,
                status: 'not_found',
                feedback: [],
                message: '会话不存在，可能已过期或服务已重启'
            };
    }
    /**
     * 旧版 API 兼容：保留直接等待的内部方法，新的 MCP 工具不调用它。
     */
    async collectFeedback(workSummary, timeoutSeconds) {
        if (!this.isServerRunning) {
            await this.start();
        }
        const sessionId = this.generateSessionId();
        const now = Date.now();
        const timeoutMs = Math.max(10, timeoutSeconds) * 1000;
        return new Promise((resolve, reject) => {
            const session = {
                workSummary,
                feedback: [],
                startTime: now,
                timeout: timeoutMs,
                status: 'waiting',
                resolve,
                reject
            };
            this.sessionStorage.createSession(sessionId, session);
            this.armSessionTimer(sessionId, timeoutMs);
            const feedbackUrl = this.generateFeedbackUrl();
            logger.info(`创建旧版直接等待会话: ${sessionId}, 超时: ${timeoutSeconds}秒`);
            logger.mcpFeedbackPageCreated(sessionId, feedbackUrl, timeoutSeconds);
            void this.openFeedbackPage().catch(error => {
                logger.error('打开反馈页面失败:', error);
                this.clearSessionTimer(sessionId);
                this.sessionStorage.deleteSession(sessionId);
                reject(error);
            });
        });
    }
    buildFeedbackSnapshot(sessionId, session) {
        const status = session.status ?? 'waiting';
        const deadline = session.startTime + session.timeout;
        const remaining = status === 'waiting' ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : 0;
        const snapshot = {
            session_id: sessionId,
            status,
            work_summary: session.workSummary,
            feedback: session.feedback || [],
            created_at: session.startTime,
            deadline,
            remaining_seconds: remaining
        };
        if (session.error)
            snapshot.message = session.error;
        return snapshot;
    }
    /**
     * 反馈页面地址：就是服务根地址（如 http://localhost:18053），不带任何会话参数。
     * 页面自己会选中正在等回复的对话；误关窗口后，直接重新访问这个地址就能继续对话。
     */
    generateFeedbackUrl() {
        if (this.config.serverBaseUrl)
            return this.config.serverBaseUrl;
        const host = this.config.serverHost || 'localhost';
        return `http://${host}:${this.port}`;
    }
    /**
     * 打开反馈页面
     */
    async openFeedbackPage() {
        const url = this.generateFeedbackUrl();
        logger.info(`打开反馈页面: ${url}`);
        // 已有页面连着（Socket.IO 客户端在线）就不弹新标签，页面会自动拉到新会话
        const clientCount = () => this.io?.engine?.clientsCount ?? 0;
        const clients = clientCount();
        if (clients > 0) {
            logger.info(`已有 ${clients} 个客户端连接，跳过自动打开浏览器`);
            return;
        }
        // 网页服务刚启动（多半是 MCP 重启后的第一次汇报）时，旧标签页的 Socket.IO 还在退避重连，
        // 几秒内就会连回来。先等一等再决定要不要开新标签，否则每重启一次就多出一个重复标签页。
        if (Date.now() - this.startedAtMs < WebServer.PAGE_RECONNECT_WINDOW_MS) {
            const reconnected = await waitUntil(() => clientCount() > 0, WebServer.PAGE_RECONNECT_GRACE_MS);
            if (reconnected) {
                logger.info(`旧页面已重连（${clientCount()} 个客户端），跳过自动打开浏览器`);
                return;
            }
        }
        // Windows 服务（SYSTEM / Session 0）里 open() 弹出的浏览器用户桌面看不见：
        // 配置 MCP_BROWSER_OPEN_TASK 后，改为触发以登录用户身份注册的计划任务来开浏览器
        const taskName = process.env['MCP_BROWSER_OPEN_TASK'];
        if (taskName && process.platform === 'win32') {
            const { execFile } = await import('child_process');
            execFile('schtasks', ['/run', '/tn', taskName], (err) => {
                if (err) {
                    logger.warn(`计划任务 ${taskName} 触发失败: ${err.message}，请手动访问 ${url}`);
                }
                else {
                    logger.info(`已通过计划任务 ${taskName} 在用户会话打开浏览器`);
                }
            });
            return;
        }
        try {
            const open = await import('open');
            await open.default(url);
            logger.info('浏览器已打开反馈页面');
        }
        catch (error) {
            logger.warn('无法自动打开浏览器:', error);
            logger.info(`请手动打开浏览器访问: ${url}`);
        }
    }
    /**
     * 生成会话ID
     */
    generateSessionId() {
        return `feedback_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }
    /**
     * 启动Web服务器
     */
    async start() {
        if (this.isServerRunning) {
            logger.warn('Web服务器已在运行中');
            return;
        }
        try {
            // 根据配置选择端口策略
            if (this.config.forcePort) {
                // 强制端口模式
                logger.info(`强制端口模式: 尝试使用端口 ${this.config.webPort}`);
                // 根据配置决定是否清理端口
                if (this.config.cleanupPortOnStart) {
                    logger.info(`启动时端口清理已启用，清理端口 ${this.config.webPort}`);
                    await this.portManager.cleanupPort(this.config.webPort);
                }
                this.port = await this.portManager.forcePort(this.config.webPort, this.config.killProcessOnPortConflict || false);
            }
            else {
                // 智能端口模式：使用新的冲突解决方案
                logger.info(`智能端口模式: 尝试使用端口 ${this.config.webPort}`);
                this.port = await this.portManager.resolvePortConflict(this.config.webPort);
            }
            // 启动服务器前再次确认端口可用
            const bindHost = this.config.serverHost;
            logger.info(`准备在 ${bindHost || '0.0.0.0'}:${this.port} 启动服务器...`);
            // 启动服务器（指定 MCP_SERVER_HOST 时仅 bind 该地址，未指定保持原行为 bind 0.0.0.0 向后兼容）
            await new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                    reject(new Error('Server start timeout'));
                }, 10000);
                const onListen = (error) => {
                    clearTimeout(timeout);
                    if (error) {
                        reject(error);
                        return;
                    }
                    // 端口为 0 时由操作系统动态分配，必须以实际监听地址为准。
                    const address = this.server.address();
                    if (!address || typeof address === 'string') {
                        reject(new Error('Server did not expose a bound port'));
                        return;
                    }
                    this.port = address.port;
                    resolve();
                };
                if (bindHost) {
                    this.server.listen(this.port, bindHost, onListen);
                }
                else {
                    this.server.listen(this.port, onListen);
                }
            });
            this.isServerRunning = true;
            this.startedAtMs = Date.now();
            this.consumedWatcher.start();
            this.threadSyncWatcher.start();
            this.cursorRunWatcher.start();
            // 根据配置显示不同的启动信息
            const serverUrl = `http://localhost:${this.port}`;
            if (this.config.forcePort) {
                logger.info(`Web服务器启动成功 (强制端口): ${serverUrl}`);
            }
            else {
                logger.info(`Web服务器启动成功: ${serverUrl}`);
            }
            if (this.config.useFixedUrl) {
                logger.info(`固定URL模式已启用，访问地址: ${serverUrl}`);
            }
            // 发送MCP日志通知，包含端口和URL信息
            logger.mcpServerStarted(this.port, serverUrl);
        }
        catch (error) {
            logger.error('Web服务器启动失败:', error);
            throw new MCPError('Failed to start web server', 'WEB_SERVER_START_ERROR', error);
        }
    }
    /**
     * 优雅停止Web服务器
     */
    async gracefulStop() {
        if (!this.isServerRunning) {
            return;
        }
        const currentPort = this.port;
        logger.info(`开始优雅停止Web服务器 (端口: ${currentPort})...`);
        try {
            // 1. 停止接受新连接
            if (this.server) {
                this.server.close();
            }
            // 2. 通知所有客户端即将关闭
            if (this.io) {
                this.io.emit('server_shutdown', {
                    message: '服务器即将关闭',
                    timestamp: new Date().toISOString()
                });
                // 等待客户端处理关闭通知
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            // 3. 关闭所有Socket连接
            if (this.io) {
                this.io.close();
            }
            // 4. 清理会话数据
            this.consumedWatcher.stop();
            this.threadSyncWatcher.stop();
            this.cursorRunWatcher.stop();
            this.activityWriter.flush(); // 熔断起点马上落盘，重启后接着算
            this.sessionStorage.clear();
            this.sessionStorage.stopCleanupTimer();
            // 5. 等待所有异步操作完成
            await new Promise(resolve => setTimeout(resolve, 2000));
            this.isServerRunning = false;
            logger.info(`Web服务器已优雅停止 (端口: ${currentPort})`);
        }
        catch (error) {
            logger.error('优雅停止Web服务器时出错:', error);
            // 即使出错也要标记为已停止
            this.isServerRunning = false;
            throw error;
        }
    }
    /**
     * 停止Web服务器
     */
    async stop() {
        if (!this.isServerRunning) {
            return;
        }
        const currentPort = this.port;
        logger.info(`正在停止Web服务器 (端口: ${currentPort})...`);
        try {
            // 清理所有活跃会话
            this.consumedWatcher.stop();
            this.threadSyncWatcher.stop();
            this.cursorRunWatcher.stop();
            this.activityWriter.flush(); // 熔断起点马上落盘，重启后接着算
            for (const t of this.sessionTimers.values())
                clearTimeout(t);
            this.sessionTimers.clear();
            this.sessionStorage.clear();
            this.sessionStorage.stopCleanupTimer();
            // 关闭所有WebSocket连接
            this.io.disconnectSockets(true);
            // 关闭Socket.IO
            this.io.close();
            // 关闭HTTP服务器
            await new Promise((resolve, reject) => {
                const timeout = setTimeout(() => {
                    reject(new Error('Server close timeout'));
                }, 5000);
                this.server.close((error) => {
                    clearTimeout(timeout);
                    if (error) {
                        reject(error);
                    }
                    else {
                        resolve();
                    }
                });
            });
            this.isServerRunning = false;
            logger.info(`Web服务器已停止 (端口: ${currentPort})`);
            // 等待端口完全释放
            logger.info(`等待端口 ${currentPort} 完全释放...`);
            try {
                await this.portManager.waitForPortRelease(currentPort, 3000);
                logger.info(`端口 ${currentPort} 已完全释放`);
            }
            catch (error) {
                logger.warn(`端口 ${currentPort} 释放超时，但服务器已停止`);
            }
        }
        catch (error) {
            logger.error('停止Web服务器时出错:', error);
            throw error;
        }
    }
    /**
     * 检查服务器是否运行
     */
    isRunning() {
        return this.isServerRunning;
    }
    /**
     * 获取服务器端口
     */
    getPort() {
        return this.port;
    }
}
//# sourceMappingURL=web-server.js.map