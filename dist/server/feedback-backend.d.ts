/**
 * MCP 工具背后的「反馈后端」：collect_feedback / wait_feedback / poll_feedback / check_pending_instructions
 * 真正干活的地方。
 *
 *   DaemonBackend（daemon/daemon-backend.ts）  默认：转发给后台服务，本进程不监听任何端口
 *   LocalBackend（本文件）                       网页服务就跑在本进程里（HTTP 传输模式、测试）
 */
import type { FeedbackSessionSnapshot } from '../types/index.js';
import type { PendingInstruction } from '../utils/pending-instruction-store.js';
import type { WebServer } from './web-server.js';
export interface CreateSessionOptions {
    title?: string | undefined;
    /** 钩子认领到的 Cursor 对话 ID / 对话标题 */
    conversationId?: string | undefined;
    chatName?: string | undefined;
}
export interface FeedbackBackend {
    /** 聊天页端口；还没连上过后端时为 undefined */
    readonly port: number | undefined;
    createSession(workSummary: string, timeoutSeconds: number, opts?: CreateSessionOptions): Promise<FeedbackSessionSnapshot>;
    /** 最多阻塞 waitSeconds 秒；signal 取消表示这次等待被 Cursor 掐掉了 */
    waitForFeedback(sessionId: string, waitSeconds: number, signal?: AbortSignal): Promise<FeedbackSessionSnapshot>;
    /** 立即查询会话状态（顺带告诉对话「AI 还活着」） */
    pollFeedback(sessionId: string): Promise<FeedbackSessionSnapshot>;
    takePendingInstructions(title?: string): Promise<PendingInstruction[]>;
    /** AI 真正拿到了用户的回复：做个标记（失败不影响送达） */
    markReplyDelivered(sessionId: string): Promise<void>;
}
/** 网页服务在本进程里：直接调用它 */
export declare class LocalBackend implements FeedbackBackend {
    private readonly load;
    constructor(load: () => Promise<WebServer>);
    private web;
    get port(): number | undefined;
    private running;
    createSession(workSummary: string, timeoutSeconds: number, opts?: CreateSessionOptions): Promise<FeedbackSessionSnapshot>;
    waitForFeedback(sessionId: string, waitSeconds: number, signal?: AbortSignal): Promise<FeedbackSessionSnapshot>;
    pollFeedback(sessionId: string): Promise<FeedbackSessionSnapshot>;
    takePendingInstructions(title?: string): Promise<PendingInstruction[]>;
    markReplyDelivered(sessionId: string): Promise<void>;
}
