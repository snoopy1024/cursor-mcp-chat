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
export function resolveWaitSeconds(requested: unknown, limits: WaitLimits): number {
  const asked = typeof requested === 'number' && Number.isFinite(requested) ? Math.floor(requested) : limits.max;
  const floor = Math.min(limits.min, limits.max);
  return Math.max(1, Math.min(limits.max, Math.max(floor, asked)));
}

/** 毫秒 -> “X 分 Y 秒”（不足 1 分钟只写秒） */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

/**
 * 仍在等待时返回给 AI 的文字。
 * 每次内容都不同（第几次、已等多久），并明确告诉模型：这是正常等待、不要收尾、收尾的后果。
 * 保留「仍在等待用户回复」「status: waiting」「再次调用 wait_feedback」这几个关键词，旧的解析和测试依赖它们。
 */
export function buildWaitingText(p: {
  sessionId: string;
  remainingSeconds: number;
  waitCount: number;
  elapsedMs: number;
}): string {
  return [
    `反馈会话 ${p.sessionId} 仍在等待用户回复（第 ${p.waitCount} 次续等，已累计等待 ${formatElapsed(p.elapsedMs)}）。`,
    'status: waiting',
    `remaining_seconds: ${p.remainingSeconds}`,
    '【这是正常的等待，不是死循环，也不是任务失败】用户在网页上还没来得及回复。',
    '请立刻再次调用 wait_feedback（不要传 wait_seconds，无需先 poll），不要输出最终回答，不要结束本轮。',
    '你一旦结束本轮，用户之后在网页上的回复就没有人接收，还得回 Cursor 重新发起一次对话（会被重复计费）。',
    '只有工具结果里明确写着“用户长时间未响应，任务结束”，或用户明确说结束，才可以结束。',
  ].join('\n');
}
