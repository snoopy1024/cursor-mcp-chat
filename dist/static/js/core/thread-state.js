// 对话在列表里的“活跃度”：
//   running  AI 正在干活（用户回复后、AI 还没再次汇报）→ 黑色标题 + 右侧转圈
//   result   AI 已经汇报、等你回复 → 黑色标题 + 右侧绿点
//   idle     已结束 / 不再运行 → 灰色标题
// MCP 只能看到“工具调用的边界”，没法知道 Cursor 里的对话是不是被手动停了：
// 所以“工作中”超过 STALE_WORKING_MS 没动静，就当它已经不在运行。
export const STALE_WORKING_MS = 30 * 60 * 1000;

export function presence(thread, now = Date.now()) {
  if (thread.status === 'waiting') return 'result';
  if (thread.status === 'working' && now - (thread.statusSince || 0) < STALE_WORKING_MS) return 'running';
  return 'idle';
}
