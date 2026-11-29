/**
 * 默认的反馈后端：把工具调用转发给后台服务（唯一占着聊天页端口的进程）。
 *
 * 本进程不监听任何端口。后台没起来就拉起它；后台中途没了（崩溃 / 空闲退出 / 被换成新版本）就重新找、必要时重新拉起，重试一次。
 */
import { type Config, type FeedbackSessionSnapshot } from '../types/index.js';
import type { CreateSessionOptions, FeedbackBackend } from '../server/feedback-backend.js';
import type { PendingInstruction } from '../utils/pending-instruction-store.js';
import { type DaemonConnection } from './launcher.js';
export declare class DaemonBackend implements FeedbackBackend {
    private readonly config;
    private readonly clientKey;
    private readonly ensure;
    private conn;
    private connecting;
    /**
     * @param clientKey 这个 MCP 进程（= 这个 Cursor 窗口）的标识：没有标题的对话靠它区分窗口
     * @param ensure    找到 / 拉起后台的函数（测试时替换）
     */
    constructor(config: Config, clientKey: string, ensure?: (config: Config) => Promise<DaemonConnection>);
    get port(): number | undefined;
    private connect;
    /** 发一个请求；后台连不上 / 令牌失效（它重启过）就重新找一次后台，再试一次 */
    private call;
    createSession(workSummary: string, timeoutSeconds: number, opts?: CreateSessionOptions): Promise<FeedbackSessionSnapshot>;
    waitForFeedback(sessionId: string, waitSeconds: number, signal?: AbortSignal): Promise<FeedbackSessionSnapshot>;
    pollFeedback(sessionId: string): Promise<FeedbackSessionSnapshot>;
    takePendingInstructions(title?: string): Promise<PendingInstruction[]>;
    markReplyDelivered(sessionId: string): Promise<void>;
}
