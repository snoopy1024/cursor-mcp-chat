// 钩子核心逻辑（纯函数，便于测试）：
// AI 每次工具调用结束后，如果用户在网页上排了队，就把指令注入模型上下文，实现“执行中实时干预”。

import { PendingInstruction, PendingInstructionStore } from '../utils/pending-instruction-store.js';
import type { HookPayload } from './hook-io.js';
import { isFeedbackTool, learnRoute, resolveThreadIds, toolNameOf } from './route-map.js';

export interface InjectResult {
  output: Record<string, unknown>;
  taken: PendingInstruction[];
}

export function buildContext(items: readonly PendingInstruction[]): string {
  return [
    '【用户在你执行期间，通过反馈网页实时插入了新指令，请优先处理】',
    ...items.map((it, i) => `[#${i + 1}] ${it.content}`),
    '',
    '请先按这些指令调整你正在做的事，做完再继续原来的任务；不需要为此专门回复确认。',
  ].join('\n');
}

export function injectQueued(payload: HookPayload): InjectResult {
  const none: InjectResult = { output: {}, taken: [] };

  learnRoute(payload);
  if (isFeedbackTool(toolNameOf(payload))) return none;

  const threadIds = resolveThreadIds(payload);
  if (!threadIds.length || !PendingInstructionStore.hasPendingForThreads(threadIds)) return none;

  const taken = PendingInstructionStore.consumeForThreads(threadIds);
  if (!taken.length) return none;
  return { output: { additional_context: buildContext(taken) }, taken };
}
