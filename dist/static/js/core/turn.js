// “一轮执行”的时间计算（纯函数，不碰 DOM）：
// 一轮 = 用户发出回复/指令 -> AI 再次汇报。用时 = 汇报时刻 - 这一轮里最早的一条用户消息。

const isReport = (m) => m.role === 'ai' && m.kind === 'report';

// 从 end（不含）往前找到上一次 AI 汇报为止，这中间最早的一条（没撤回的）用户消息的时间
function turnStartTs(list, end) {
  let start = null;
  for (let i = end - 1; i >= 0; i--) {
    const m = list[i];
    if (isReport(m)) break;
    if (m.role === 'user' && !m.withdrawn) start = m.ts;
  }
  return start;
}

/** 第 index 条 AI 汇报花了多久（毫秒）。不是汇报、或这一轮没有用户消息（比如第一条汇报）时返回 0 */
export function reportElapsed(list, index) {
  const m = list[index];
  if (!m || !isReport(m)) return 0;
  const start = turnStartTs(list, index);
  return start == null ? 0 : Math.max(0, m.ts - start);
}

/** AI 正在执行的这一轮从什么时候开始：最后一次汇报之后用户发的第一条消息；没有就用线程进入“工作中”的时刻 */
export function runStart(list, thread) {
  return turnStartTs(list, list.length) ?? thread?.statusSince ?? Date.now();
}
