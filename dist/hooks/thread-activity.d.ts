import type { HookPayload } from './hook-io.js';
/**
 * stop 钩子这一轮没有把 AI 叫回去，说明这个对话在 Cursor 里已经停了（被中止 / 出错 / AI 收尾 / 叫回次数用完），
 * 落到线程数据上（具体怎么落见 stopThread）。
 */
export declare function markStopped(payload: HookPayload, now?: number): void;
/**
 * AI 在一个已显示“已结束”的对话里又调用了工具：用户在 Cursor 里重新发了消息，AI 正在执行。
 * 汇报类工具不算（collect_feedback 自己会把线程拉回“等你回复”）。
 */
export declare function markActive(payload: HookPayload, now?: number): void;
//# sourceMappingURL=thread-activity.d.ts.map