/**
 * 排队指令里的图片怎么送到 AI 手里。三条送达通道，格式各不相同：
 *
 *   - check_pending_instructions（MCP 工具结果）：可以带真正的 image 内容块
 *   - 下次汇报时带走（作为反馈结果）：同样走 image 内容块，这里转成 ImageData
 *   - Cursor 钩子注入：只能塞一段文字，所以把图片本地路径写进去，让 AI 用 Read 工具读
 */
import type { ImageData } from '../types/index.js';
import type { PendingInstruction } from './pending-instruction-store.js';
export type QueuedContentBlock = {
    type: 'text';
    text: string;
} | {
    type: 'image';
    data: string;
    mimeType: string;
};
/**
 * 一条指令的文字描述。
 *   hook   —— 图片只能给路径，要求 AI 用 Read 工具查看
 *   inline —— 图片会作为 image 块跟在文字后面，文字里只做标注
 */
export declare function describeInstruction(item: PendingInstruction, index: number, mode: 'hook' | 'inline'): string;
/** 排队指令里的图片读成 ImageData（作为反馈结果里的真图片） */
export declare function loadImageData(items: readonly PendingInstruction[]): ImageData[];
/** AI 下次汇报时带走排队指令：作为“反馈”的文字部分 */
export declare function buildQueuedFeedbackText(taken: readonly PendingInstruction[]): string;
/** check_pending_instructions 的返回内容：文字 + 每张图一个 image 块 */
export declare function buildPendingToolContent(taken: readonly PendingInstruction[]): QueuedContentBlock[];
//# sourceMappingURL=pending-images.d.ts.map