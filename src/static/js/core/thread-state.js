// 对话在列表里的“活跃度”：
//   running  AI 正在干活（用户回复后、AI 还没再次汇报）→ 黑色标题 + 右侧转圈
//   result   AI 已经汇报、等你回复 → 黑色标题 + 右侧绿点
//   idle     已结束 / 不再运行 / AI 已不在等你 → 灰色标题
//
// “AI 还在不在等你”服务端能知道（thread.alive）：AI 卡在 MCP 的 wait_feedback 里时会持续打心跳；
// Cursor 里点了停止 / 关了对话，等待被取消、心跳停掉（stop 钩子还会直接告知），服务端就把 alive 置为 false。
// “工作中”只能靠 stop 钩子判断结束；没装钩子时，超过 STALE_WORKING_MS 没动静就当它已经不在运行。
import { fmtCountdown } from './utils.js';

export const STALE_WORKING_MS = 30 * 60 * 1000;

/**
 * 这个对话的消息现在发不出去（Cursor 那边没人在收）的原因：
 *   ended    对话已结束
 *   stopped  AI 还挂着“等你回复”，但已经不在等了（被中止 / 对话被关）
 * 能发（或能排队）返回 null。服务端没给 alive（旧版本）按“还活着”处理，不误伤。
 */
export function offlineReason(thread) {
  if (!thread) return null;
  if (thread.status === 'ended') return 'ended';
  if (thread.status === 'waiting' && thread.alive === false) return 'stopped';
  return null;
}

/**
 * 输入框现在的模式：
 *   none     没选对话
 *   offline  Cursor 那边没人在收（对话结束 / 被中止 / 被关闭）
 *   reply    AI 在等你，直接回复
 *   queue    AI 在工作，先排队
 */
export function composerMode(thread) {
  if (!thread) return 'none';
  if (offlineReason(thread)) return 'offline';
  return thread.status === 'waiting' && thread.waitingSessionId ? 'reply' : 'queue';
}

/**
 * 输入框的 placeholder：等你回复和倒计时合并成一句，不再单独放状态小字。
 *   继续回复 AI，57:40 后会自动结束对话   倒计时从这次汇报弹出页面开始，回复发出后取消、下次汇报重新开始
 */
export function composerPlaceholder(thread, now = Date.now()) {
  switch (composerMode(thread)) {
    case 'reply': {
      if (!thread.deadlineAt) return '继续回复 AI…';
      const left = thread.deadlineAt - now;
      return left > 0 ? `继续回复 AI，${fmtCountdown(left)} 后会自动结束对话` : '继续回复 AI，即将自动结束对话';
    }
    case 'queue':
      return 'AI 正在工作，可先写下要补充的内容…';
    case 'offline':
      return '请回 Cursor 发消息';
    default:
      return '请先在左侧选择一个对话';
  }
}

export const OFFLINE_NOTE = {
  ended: '对话已结束。想继续的话，请回到 Cursor 发一条消息，AI 会重新汇报到这里。',
  stopped: 'AI 已经不在等你了（Cursor 里的对话已停止或被关闭）。请回到 Cursor 发一条消息，AI 会重新汇报到这里。',
};

export function presence(thread, now = Date.now()) {
  if (thread.status === 'waiting') return thread.alive === false ? 'idle' : 'result';
  if (thread.status === 'working' && now - (thread.statusSince || 0) < STALE_WORKING_MS) return 'running';
  return 'idle';
}
