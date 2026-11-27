// 钩子 → 网页：把 Cursor 里“对话停了 / 又动起来了”告诉聊天页。
// 钩子是独立进程，只能写共享的线程数据；网页所在的进程会定时对账并推给页面（见 ThreadSyncWatcher）。
// 只按对话 ID 严格认人，不靠目录名猜，避免把别的对话的状态改错。

import { stopThread } from '../server/hub/thread-lifecycle.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import type { HookPayload } from './hook-io.js';
import { isFeedbackTool, resolveConversationThread, toolNameOf } from './route-map.js';

/**
 * stop 钩子这一轮没有把 AI 叫回去，说明这个对话在 Cursor 里已经停了（被中止 / 出错 / AI 收尾 / 叫回次数用完），
 * 落到线程数据上（具体怎么落见 stopThread）。
 */
export function markStopped(payload: HookPayload, now: number = Date.now()): void {
  const thread = resolveConversationThread(payload);
  if (thread) stopThread(thread, now);
}

/**
 * AI 在一个已显示“已结束”的对话里又调用了工具：用户在 Cursor 里重新发了消息，AI 正在执行。
 * 汇报类工具不算（collect_feedback 自己会把线程拉回“等你回复”）。
 */
export function markActive(payload: HookPayload, now: number = Date.now()): void {
  if (isFeedbackTool(toolNameOf(payload))) return;
  const thread = resolveConversationThread(payload);
  if (thread?.status === 'ended') {
    ThreadStore.update(thread.id, { status: 'working', statusSince: now });
  }
}
