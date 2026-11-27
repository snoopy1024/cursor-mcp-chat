/**
 * 长阻塞等待的策略：让「AI 在 Cursor 里挂着等用户」能稳定撑过 1 小时以上。
 *
 * 为什么要长阻塞（2026-11-27 的结论，来自 Cursor 自带代码和对话记录）：
 * - Cursor 对单次 MCP 工具调用：空闲超时 120 秒（收到 progress 通知就重新计时），总时长上限 60 分钟。
 *   所以只要持续发 progress 心跳，一次调用可以安心挂 20 分钟以上。
 * - 真正让对话提前结束的不是超时，而是模型自己：wait_feedback 每次返回 `waiting`，
 *   模型就多一次「放弃、写最终回答」的机会；Cursor 的循环检测还会警告重复轮询，模型越来越怕「空转」。
 *   一次调用挂得越久，模型被迫做决定的次数就越少（1 小时只有 3 次，而不是 80 次）。
 */
export interface WaitLimits {
    /** 单次最长阻塞秒数 */
    max: number;
    /** 最短阻塞秒数：AI 传的 wait_seconds 比它小就被抬高（用户规则里常写「≤45 秒」，那会让模型每分钟都有机会收尾） */
    min: number;
}
/** 算出这次 wait_feedback 实际阻塞多少秒：没传按最长，传了太小抬到最短，传太大压到最长 */
export declare function resolveWaitSeconds(requested: unknown, limits: WaitLimits): number;
/** 毫秒 -> “X 分 Y 秒”（不足 1 分钟只写秒） */
export declare function formatElapsed(ms: number): string;
/**
 * 仍在等待时返回给 AI 的文字。
 * 每次内容都不同（第几次、已等多久），并明确告诉模型：这是正常等待、不要收尾、收尾的后果。
 * 保留「仍在等待用户回复」「status: waiting」「再次调用 wait_feedback」这几个关键词，旧的解析和测试依赖它们。
 */
export declare function buildWaitingText(p: {
    sessionId: string;
    remainingSeconds: number;
    waitCount: number;
    elapsedMs: number;
}): string;
//# sourceMappingURL=wait-policy.d.ts.map