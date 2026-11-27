/**
 * 对话“还活着吗”的心跳
 *
 * 「活着」= AI 还卡在 MCP 的 wait_feedback 里等网页输入。Cursor 里点停止、关对话、
 * 对话循环结束，这个调用都会被取消，之后就没人再等网页回复了。
 *
 * 心跳按线程落一个小文件（和线程数据放一起）：钩子、别的 MCP 进程都能读写，网页所在的进程据此判断。
 *   waiting  有一个 wait_feedback 正在阻塞，每 HEARTBEAT_MS 续一次
 *   idle     一次等待正常返回 / AI 刚发完汇报，马上会再来等（给模型思考留一段时间）
 *   aborted  等待被取消：多半是 Cursor 被点了停止；但 Cursor 到点也会取消再重发，所以留一小段缓冲
 *   dead     钩子明确告知这轮对话已经结束，没有缓冲，直接算不在了
 *
 * 没有心跳文件（旧数据 / 旧版本进程在管）按「不知道」处理，不禁用任何人的发送。
 */
export type BeatState = 'waiting' | 'idle' | 'aborted' | 'dead';
export interface Beat {
    state: BeatState;
    ts: number;
}
/** 阻塞等待期间的心跳间隔 */
export declare const HEARTBEAT_MS = 15000;
/** 各状态下，多久没有新心跳就判定 AI 不在了 */
export declare const ALIVE_WINDOW_MS: Record<Exclude<BeatState, 'dead'>, number>;
/** 纯函数：这条心跳在 now 时刻是否仍算“活着”；没有心跳记录按活着处理（不知道就不拦） */
export declare function isAlive(beat: Beat | undefined, now?: number): boolean;
export declare const Liveness: {
    /** 写一次心跳；写不进去不影响主流程 */
    beat(threadId: string, state: BeatState, now?: number): void;
    read(threadId: string): Beat | undefined;
    /** 这个线程现在算不算活着（没有记录 = 不知道 = 活着） */
    isAlive(threadId: string, now?: number): boolean;
    clear(threadId: string): void;
};
//# sourceMappingURL=liveness.d.ts.map