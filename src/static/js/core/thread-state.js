// 对话在列表里的“活跃度”：
//   running  AI 正在干活（用户回复后、AI 还没再次汇报）→ 黑色标题 + 右侧转圈
//   result   AI 已经汇报、等你回复 → 黑色标题 + 右侧倒计时；有新汇报还没点进去看时再加一个绿点（见 rowIndicator）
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
 * 输入框此刻能做什么（比 composerMode 多看一样：页面有没有连上服务）：
 *   typing   能不能输入 / 删除文字。只有“没选对话”时不能；其余任何时候都能——
 *            否则输入框里已经有内容（草稿、撤回回来的指令）时，断线 / 对话停了就删不掉了
 *   sending  能不能发送、排队、添加附件：要有对话、Cursor 那边有人在收、页面还连着服务
 *   reason   不能发送的原因：none 没选对话 / offline Cursor 没人在收 / disconnected 页面没连上服务；能发是 null
 */
export function composerAccess(thread, connected = true) {
  const mode = composerMode(thread);
  if (mode === 'none') return { typing: false, sending: false, reason: 'none' };
  if (mode === 'offline') return { typing: true, sending: false, reason: 'offline' };
  if (!connected) return { typing: true, sending: false, reason: 'disconnected' };
  return { typing: true, sending: true, reason: null };
}

/**
 * 聊天页右上角「结束对话」按钮的文案；AI 不在等你回复时没有这个按钮（返回空字符串）。
 *   57:40 结束对话   倒计时从这次汇报弹出页面开始，回复发出后取消、下次汇报重新开始；到点后服务端会自动结束
 */
export function endButtonLabel(thread, now = Date.now()) {
  if (composerMode(thread) !== 'reply') return '';
  return thread.deadlineAt ? `${fmtCountdown(thread.deadlineAt - now)} 结束对话` : '结束对话';
}

/** 结束对话确认弹窗里的小字：不点结束的话，倒计时到点网页端也会自动结束。没有倒计时返回空字符串 */
export function autoEndNote(thread, now = Date.now()) {
  if (composerMode(thread) !== 'reply' || !thread.deadlineAt) return '';
  const left = thread.deadlineAt - now;
  return left > 0 ? `若始终没有输入，网页端也会在 ${fmtCountdown(left)} 后自动结束对话。` : '网页端即将自动结束对话。';
}

/** 输入框的 placeholder。倒计时不在这里，在右上角的结束按钮里（见 endButtonLabel） */
export function composerPlaceholder(thread, connected = true) {
  switch (composerMode(thread)) {
    case 'reply':
    case 'queue':
      if (!connected) return '与服务的连接已中断，重连后才能发送；可以先写下内容';
      return composerMode(thread) === 'reply' ? '继续回复Cursor' : 'Cursor 执行中，可先写下需求排队，执行完后自动发送';
    case 'offline': // 已结束 / AI 已停止：不再单独放横幅，提示直接写在输入框里
      return '网页端对话已结束，如要继续对话，请在Cursor此对话里发消息重新触发';
    default:
      return '请先在左侧选择一个对话';
  }
}

/**
 * 对话列表一行最右侧的指示（倒计时另算，有结果的对话始终显示）：
 *   running  AI 在干活：转圈
 *   new      有新汇报、你还没点进去看过：绿点；点进去看过后绿点消失，只剩倒计时
 *   null     什么都不显示（没有红点：未读和绿点合并成了这一个绿点）
 */
export function rowIndicator(state, unread) {
  if (state === 'running') return 'running';
  if (state === 'result' && unread) return 'new';
  return null;
}

export function presence(thread, now = Date.now()) {
  if (thread.status === 'waiting') return thread.alive === false ? 'idle' : 'result';
  if (thread.status === 'working' && now - (thread.statusSince || 0) < STALE_WORKING_MS) return 'running';
  return 'idle';
}
