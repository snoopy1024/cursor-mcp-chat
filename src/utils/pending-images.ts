/**
 * 排队指令里的图片怎么送到 AI 手里。三条送达通道，格式各不相同：
 *
 *   - check_pending_instructions（MCP 工具结果）：可以带真正的 image 内容块
 *   - 下次汇报时带走（作为反馈结果）：同样走 image 内容块，这里转成 ImageData
 *   - Cursor 钩子注入：只能塞一段文字，所以把图片本地路径写进去，让 AI 用 Read 工具读
 */

import fs from 'fs';
import type { ImageData } from '../types/index.js';
import type { PendingImage, PendingInstruction } from './pending-instruction-store.js';

export type QueuedContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

const readBase64 = (img: PendingImage): string | null => {
  try {
    return fs.readFileSync(img.path).toString('base64');
  } catch {
    return null; // 文件被清掉了：不影响文字送达
  }
};

/**
 * 一条指令的文字描述。
 *   hook   —— 图片只能给路径，要求 AI 用 Read 工具查看
 *   inline —— 图片会作为 image 块跟在文字后面，文字里只做标注
 */
export function describeInstruction(item: PendingInstruction, index: number, mode: 'hook' | 'inline'): string {
  const head = `[#${index + 1}] ${item.content || '（只有图片）'}`;
  const images = item.images ?? [];
  if (!images.length) return head;

  const lines = images.map((img, i) => {
    if (mode === 'hook') return `    图片 ${i + 1}：${img.name}，路径 ${img.path}（请用 Read 工具查看）`;
    return fs.existsSync(img.path) ? `    图片 ${i + 1}：${img.name}（见下方图片）` : `    图片 ${i + 1}：${img.name}（图片文件已丢失）`;
  });
  return [head, ...lines].join('\n');
}

/** 排队指令里的图片读成 ImageData（作为反馈结果里的真图片） */
export function loadImageData(items: readonly PendingInstruction[]): ImageData[] {
  const out: ImageData[] = [];
  for (const item of items) {
    for (const img of item.images ?? []) {
      const b64 = readBase64(img);
      if (b64) out.push({ name: img.name, type: img.type, size: img.size, data: `data:${img.type};base64,${b64}` });
    }
  }
  return out;
}

/** AI 下次汇报时带走排队指令：作为“反馈”的文字部分 */
export function buildQueuedFeedbackText(taken: readonly PendingInstruction[]): string {
  return `用户提前排队了 ${taken.length} 条指令，请按顺序处理：\n` + taken.map((t, i) => describeInstruction(t, i, 'inline')).join('\n');
}

/** check_pending_instructions 的返回内容：文字 + 每张图一个 image 块 */
export function buildPendingToolContent(taken: readonly PendingInstruction[]): QueuedContentBlock[] {
  const text = [
    `PENDING_INSTRUCTIONS_FOUND count=${taken.length}`,
    'Process them in order. Each instruction below:',
    ...taken.map((t, i) => describeInstruction(t, i, 'inline')),
    '',
    'After completing them, call check_pending_instructions again to check for more.',
  ].join('\n');

  const content: QueuedContentBlock[] = [{ type: 'text', text }];
  for (const item of taken) {
    for (const img of item.images ?? []) {
      const data = readBase64(img);
      if (data) content.push({ type: 'image', data, mimeType: img.type });
    }
  }
  return content;
}
