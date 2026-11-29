/**
 * 后台服务（daemon）和各个 MCP 进程之间的内部协议。
 *
 * 架构：聊天页只由一个后台进程监听（默认 18053）。每个 Cursor 窗口的 MCP 进程不监听任何端口，
 * 只通过本机 HTTP 把 collect_feedback / wait_feedback / poll_feedback / check_pending_instructions 转发给它。
 */
import type { FeedbackSessionSnapshot } from '../types/index.js';
import type { PendingInstruction } from '../utils/pending-instruction-store.js';
/** 内部协议版本：请求 / 响应的格式有不兼容改动时加 1（后台和 MCP 进程版本对不上就换掉后台） */
export declare const DAEMON_PROTOCOL = 1;
/** 内部接口的路径前缀 */
export declare const INTERNAL_PREFIX = "/internal";
/** 内部接口的访问令牌放在这个请求头里（令牌存在数据目录的 daemon.json，只有本机同一用户读得到） */
export declare const TOKEN_HEADER = "x-mcp-chat-token";
/** GET /api/version 的回答：认出「这个端口上是谁」 */
export interface InstanceInfo {
    app: string;
    version: string;
    /** 只有后台服务会带：没有这个字段 = 旧版 / 把网页服务嵌在 MCP 进程里的老实例 */
    role?: 'daemon' | undefined;
    protocol?: number | undefined;
    buildId?: string | undefined;
    pid?: number | undefined;
}
/** GET /internal/status 的回答 */
export interface DaemonStatus {
    pid: number;
    port: number;
    protocol: number;
    version: string;
    buildId: string;
    startedAt: number;
    uptimeSeconds: number;
    /** 正有 AI 挂着等回复的会话数：大于 0 时不能把后台换掉 */
    waitingSessions: number;
    /** 打开着的聊天页数量 */
    pageClients: number;
}
export interface CreateSessionRequest {
    workSummary: string;
    timeoutSeconds: number;
    title?: string | undefined;
    conversationId?: string | undefined;
    chatName?: string | undefined;
    /** 发起请求的 MCP 进程（同一个窗口的调用归到一起；没有标题的对话靠它区分窗口） */
    clientKey?: string | undefined;
}
export interface WaitRequest {
    waitSeconds: number;
}
export interface TakePendingRequest {
    title?: string | undefined;
    clientKey?: string | undefined;
}
export interface TakePendingResponse {
    items: PendingInstruction[];
}
export interface ShutdownRequest {
    /** true：有人在等也照样关（`cursor-mcp-chat stop`）；默认遇到有人在等就拒绝 */
    force?: boolean | undefined;
}
export interface ShutdownResponse {
    ok: boolean;
    reason?: 'busy' | undefined;
    waitingSessions?: number | undefined;
}
/** 后台能提供的全部能力（网页服务实现它，内部接口把它暴露给 MCP 进程） */
export interface InternalApiHost {
    createFeedbackSession(workSummary: string, timeoutSeconds: number, opts: {
        title?: string;
        conversationId?: string;
        chatName?: string;
        clientKey?: string;
    }): Promise<FeedbackSessionSnapshot>;
    waitForFeedback(sessionId: string, waitSeconds: number, signal?: AbortSignal): Promise<FeedbackSessionSnapshot>;
    pollFeedback(sessionId: string): FeedbackSessionSnapshot;
    touchSessionAlive(sessionId: string): void;
    takePendingInstructions(title?: string, clientKey?: string): PendingInstruction[];
    markReplyDelivered(sessionId: string): void;
    getActivity(): {
        waitingSessions: number;
        pageClients: number;
    };
}
