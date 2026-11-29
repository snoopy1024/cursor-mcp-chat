/**
 * cursor-mcp-chat - Web服务器实现
 */
import express from 'express';
import { IncomingMessage, ServerResponse } from 'http';
import { Config, FeedbackSessionSnapshot } from '../types/index.js';
import { PendingInstruction } from '../utils/pending-instruction-store.js';
/** MCP Streamable HTTP transport 处理函数类型（被 mcp-server.ts 注入） */
export type McpHttpHandler = (req: IncomingMessage, res: ServerResponse, parsedBody?: unknown) => Promise<void>;
/**
 * Web服务器类
 */
export declare class WebServer {
    private app;
    private server;
    private io;
    private config;
    private port;
    private isServerRunning;
    /** 附加在 GET /api/version 回答里的信息（后台服务在这里声明自己的身份，见 daemon/run-daemon.ts） */
    private instanceInfo;
    private guard;
    private imageProcessor;
    private sessionStorage;
    private mcpHttpHandler;
    private sessionTimers;
    private static readonly RESULT_RETENTION_MS;
    private static readonly HARD_CAP_MS;
    private static readonly FUSE_IDLE_MS;
    private lastHumanActivityAt;
    private threadActivityAt;
    private activityWriter;
    private static readonly PAGE_RECONNECT_WINDOW_MS;
    private static readonly PAGE_RECONNECT_GRACE_MS;
    private startedAtMs;
    private hub;
    private consumedWatcher;
    private threadSyncWatcher;
    private cursorRunWatcher;
    private readonly processKey;
    static readonly MAX_WAIT_SECONDS: number;
    static readonly MIN_WAIT_SECONDS: number;
    static get MIN_SESSION_TIMEOUT_SECONDS(): number;
    constructor(config: Config);
    /**
     * 设置优雅退出处理
     */
    private setupGracefulShutdown;
    /**
     * 设置中间件
     */
    private setupMiddleware;
    /**
     * 设置路由
     */
    private setupRoutes;
    /**
     * 注入 MCP HTTP transport handler（由 mcp-server.ts 在启动 HTTP 模式时调用）
     */
    attachMcpTransport(handler: McpHttpHandler): void;
    /** 往网页服务上挂额外的路由（后台服务用它挂内部接口）。在 start() 之前调用 */
    mountRoutes(register: (app: express.Application) => void): void;
    /** 声明这个实例的身份：会出现在 GET /api/version 的回答里，别的进程靠它认出「这是后台服务」 */
    setInstanceInfo(info: Record<string, unknown>): void;
    /** 现在有多少会话在等 AI 的用户回复、多少个聊天页开着（后台据此决定能不能被换掉 / 能不能退出） */
    getActivity(): {
        waitingSessions: number;
        pageClients: number;
    };
    /**
     * 设置Socket.IO事件处理
     */
    private setupSocketHandlers;
    /**
     * 处理反馈提交
     */
    private handleFeedbackSubmission;
    /**
     * 装载/重置某会话的服务端权威超时定时器
     */
    private armSessionTimer;
    /** 这个对话倒计时的起点：它自己最近一次新汇报 / 回复的时刻；没有线程可计时的会话才退回全局起点 */
    private activityOf;
    /** 这个对话无人响应、会被熔断结束的时刻 */
    private deadlineOf;
    private markThreadActivity;
    /** 定时器间隔不超过「距熔断线还剩多久」，保证熔断准点触发，而不是等下一个续期周期 */
    private nextTimerMs;
    private clearSessionTimer;
    /**
     * 服务端超时处理：把等待中的会话转换为可轮询的 timed_out 状态。
     */
    private handleSessionTimeout;
    /** 用户有了任何操作（回复/排队）：重置熔断计时。带 threadId 只算这个对话，不带的算所有对话 */
    private markHumanActivity;
    /** 取走的指令已经交到 AI 手里：把聊天页里的排队气泡标记为已送达 */
    private onInstructionsConsumed;
    /**
     * AI 调 check_pending_instructions：取走属于它这个对话的排队指令（FIFO）。
     * title 是它汇报时用的标题；没传就按这个窗口（clientKey）汇报过的对话。别的对话的指令留着，不替别人取。
     */
    takePendingInstructions(title?: string, clientKey?: string): PendingInstruction[];
    /**
     * 排队指令来得太晚：页面发出它的时候对话还在“执行中”，到服务端时 AI 已经汇报、正卡在 wait_feedback 里等了
     * （点 ↑ 的同时 AI 汇报了，或者图片还在上传的时候 AI 汇报了）。
     * 留在队列里它就拿不到了——AI 在等回复、不会调用工具，没有哪条取指令的通道会来——所以直接当作这次会话的回复送过去。
     * AI 已经不在等了（心跳过期）就不这么做：送过去没人收，留在队列里，等它回来由钩子 / 下次汇报取走。
     */
    private deliverQueuedToWaiting;
    /** 会话已结束时收到聊天页的回复：存为排队指令（图片先存进对话目录，随指令一起排队） */
    private queueAsPending;
    /** AI 新开会话（汇报或续等）时，如果用户已排队了指令，直接作为结果送达 */
    private completeSessionWithQueued;
    /** work_summary 只是 "." 之类的占位符：表示 AI 在续等，而不是发了一份新汇报 */
    private static isStandbySummary;
    /**
     * 创建反馈会话，立即返回句柄，不在 MCP 请求中等待浏览器回复。
     */
    createFeedbackSession(workSummary: string, timeoutSeconds: number, opts?: {
        title?: string;
        openPage?: boolean;
        conversationId?: string;
        chatName?: string;
        clientKey?: string;
    }): Promise<FeedbackSessionSnapshot>;
    /**
     * 最多阻塞 waitSeconds 秒（不超过 MAX_WAIT_SECONDS）；调用方负责在阻塞期间发 progress 心跳。
     *
     * 阻塞期间会给这个对话持续打「AI 还在等」的心跳；signal 被取消（Cursor 里点了停止 / 关了对话）
     * 就立刻收口，并记下“被取消”——一小段缓冲后网页就会知道这个对话已经没人在等了。
     */
    waitForFeedback(sessionId: string, waitSeconds?: number, signal?: AbortSignal): Promise<FeedbackSessionSnapshot>;
    /** AI 查询了会话（poll_feedback）：它还活着，只是没在阻塞等，给这个对话续一次心跳 */
    touchSessionAlive(sessionId: string): void;
    /** AI 已经拿到了这个会话里用户的回复：在对话记录里标记「已取走」（失败不影响送达） */
    markReplyDelivered(sessionId: string): void;
    /**
     * 立即读取会话状态；若刚好越过 deadline，则主动执行一次超时收口。
     */
    pollFeedback(sessionId: string): FeedbackSessionSnapshot;
    private buildFeedbackSnapshot;
    /**
     * 反馈页面地址：就是服务根地址（如 http://localhost:18053），不带任何会话参数。
     * 页面自己会选中正在等回复的对话；误关窗口后，直接重新访问这个地址就能继续对话。
     */
    private generateFeedbackUrl;
    /**
     * 打开反馈页面
     */
    private openFeedbackPage;
    /**
     * 生成会话ID
     */
    private generateSessionId;
    /**
     * 启动Web服务器
     */
    start(): Promise<void>;
    /**
     * 优雅停止Web服务器
     */
    gracefulStop(): Promise<void>;
    /**
     * 停止Web服务器
     */
    stop(): Promise<void>;
    /**
     * 检查服务器是否运行
     */
    isRunning(): boolean;
    /**
     * 获取服务器端口
     */
    getPort(): number;
}
