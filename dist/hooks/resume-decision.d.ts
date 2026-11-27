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
export declare const DEFAULT_MAX_RESUMES = 6;
export declare const DEFAULT_REPLY_GRACE_MS: number;
/** 返回 null 表示不干预（放行结束）；否则返回要自动提交的后续消息 */
export declare function decideResume(input: ResumeInput): ResumeOutput | null;
