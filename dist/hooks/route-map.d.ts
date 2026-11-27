import type { HookPayload } from './hook-io.js';
export declare function toolNameOf(payload: HookPayload): string;
/** 是不是反馈收集器自己的工具：它们自己会送达排队指令，钩子不重复处理 */
export declare function isFeedbackTool(name: string): boolean;
/** 看到 collect_feedback 调用时，记住「这个 Cursor 对话 ↔ 这个网页对话」 */
export declare function learnRoute(payload: HookPayload): void;
/** 这次工具调用属于哪些网页对话 */
export declare function resolveThreadIds(payload: HookPayload): string[];
//# sourceMappingURL=route-map.d.ts.map