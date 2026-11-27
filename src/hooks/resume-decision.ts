// stop 钩子的决策：AI 这一轮结束了，要不要自动把它叫回来继续等？
//
// 背景：Cursor 的 MCP 超时我们已经躲过了（15 秒心跳 + 单次挂 20 分钟），但「要不要结束本轮」最终是模型自己决定的，
// 它看到 waiting 之后偶尔会自作主张写最终回答，一结束，网页还在等，用户的回复就进了死会话，还得回 Cursor 重新发话（再计一次费）。
// 这个钩子是兜底：本轮结束时，如果网页对话明明还在等 / 还有没送到的消息，就用 followup_message 把 AI 叫回来。
//
// 全是纯函数 + 注入数据，方便单测；读盘、读 stdin 的事在 stop-hook.ts 里做。

import type { ThreadMessage, ThreadMeta } from '../server/hub/thread-store.js';

export interface ResumeInput {
  /** Cursor 给的结束原因：只有 completed 才可能续；aborted（用户点了停止）和 error 一律放行 */
  status: string;
  /** 这个钩子在这个对话里已经叫回 AI 几次了 */
  loopCount: number;
  thread: Pick<ThreadMeta, 'id' | 'status' | 'statusSince' | 'waitingSessionId'> | undefined;
  /** 线程最近的消息 */
  messages: readonly ThreadMessage[];
  /** 队列里有没有属于这个线程、还没被 AI 取走的排队指令 */
  hasPending: boolean;
  now: number;
  /** 熔断线：等待超过它，网页那边会自己宣布「任务结束」，这里就不要再把 AI 叫回来 */
  fuseMs: number;
  /** 最多叫回几次，防止死循环 */
  maxResumes: number;
  /** 用户回复之后多久内 AI 就结束了，才认为是「漏收」：更久的多半是 AI 处理过了、只是没打上已取走的标记 */
  replyGraceMs: number;
  /** 图片文件名 → 绝对路径，没有就返回 null */
  imagePath: (threadId: string, file: string) => string | null;
  /** 提示语里工具名前面带的 MCP 名字（mcp.json 里的键），不带就只写工具名 */
  toolPrefix?: string;
}

export interface ResumeOutput {
  followup_message: string;
}

export const DEFAULT_MAX_RESUMES = 6;
export const DEFAULT_REPLY_GRACE_MS = 2 * 60 * 1000;

/**
 * 提示语里工具怎么称呼：mcp.json 里这个 MCP 的名字因人而异，所以由 setup 写进钩子命令的 --tool-prefix 传进来；
 * 没传就只写工具名（AI 自己能对上）。
 */
function toolName(prefix: string, name: string): string {
  return prefix ? `${prefix}.${name}` : name;
}

function waitingMessage(sessionId: string, prefix: string): string {
  return [
    '【反馈页还在等你，不要结束本轮】',
    `反馈会话 ${sessionId} 还没有结束：用户没有说「结束」，页面也没有宣布「用户长时间未响应，任务结束」。你刚才不该写最终回答。`,
    `请立刻调用 ${toolName(prefix, 'wait_feedback')}({ session_id: "${sessionId}" })（不要传 wait_seconds），之后只要返回 waiting 就再次调用，直到用户回复，或工具结果明确写着「用户长时间未响应，任务结束」才可以结束。`,
    `如果提示会话不存在或已过期，就改用 ${toolName(prefix, 'collect_feedback')}（title 和之前保持一致）重新汇报，再接着等。`
  ].join('\n');
}

function queuedMessage(prefix: string): string {
  return [
    '【用户在你工作期间留了新指令，还没取走】',
    `请先调用 ${toolName(prefix, 'check_pending_instructions')}（title 和汇报时保持一致）取走并处理这些指令；处理完照常调用 ${toolName(prefix, 'collect_feedback')} 汇报。`
  ].join('\n');
}

function replyMessage(threadId: string, reply: ThreadMessage, imagePath: ResumeInput['imagePath'], prefix: string): string {
  const lines = [
    '【你漏收了用户在反馈页的回复】',
    '用户已经在反馈页回复，但你结束本轮前没有取到。回复内容如下：',
    '',
    reply.text.trim() || '（用户只发了图片）'
  ];
  const paths = (reply.images ?? [])
    .map((img) => imagePath(threadId, img.file))
    .filter((p): p is string => !!p);
  if (paths.length) {
    lines.push('', '附带的图片（请读取查看）：', ...paths.map((p) => `- ${p}`));
  }
  lines.push('', `请按这条回复继续处理，处理完照常调用 ${toolName(prefix, 'collect_feedback')} 汇报并继续等待。`);
  return lines.join('\n');
}

/** 返回 null 表示不干预（放行结束）；否则返回要自动提交的后续消息 */
export function decideResume(input: ResumeInput): ResumeOutput | null {
  if (input.status !== 'completed') return null;
  if (input.loopCount >= input.maxResumes) return null;

  const { thread } = input;
  const prefix = input.toolPrefix ?? '';
  if (!thread || thread.status === 'ended') return null;

  if (thread.status === 'waiting') {
    if (!thread.waitingSessionId) return null;
    // 等待已经超过熔断线：页面那边会（或已经）宣布任务结束，用户本来就不想再继续了
    if (input.now - thread.statusSince >= input.fuseMs) return null;
    return { followup_message: waitingMessage(thread.waitingSessionId, prefix) };
  }

  // working：AI 在干活，页面没有在等。看有没有被漏掉的东西。
  if (input.hasPending) return { followup_message: queuedMessage(prefix) };

  // 必须是对话里的最后一条：之后 AI 又汇报过，就说明这条回复早就处理了
  const last = input.messages[input.messages.length - 1];
  if (last && last.role === 'user' && last.kind === 'reply' && !last.delivered && input.now - last.ts <= input.replyGraceMs) {
    return { followup_message: replyMessage(thread.id, last, input.imagePath, prefix) };
  }
  return null;
}
