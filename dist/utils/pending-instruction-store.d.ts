/**
 * 用户临时指令存储（FIFO）
 *
 * 设计：
 *   - 使用 JSON 文件，跨进程共享（多个 Cursor 窗口 / NSSM 服务都能看到同一份）
 *   - check 时立即从 pending 队列中取出（避免 agent 看到旧任务以为还要做）
 *   - 取出后归档到 history 文件，保留 24h，方便用户回查
 *   - 文件读写带简易锁防并发损坏
 */
/** 排队指令带的图片：文件存在对话目录里，指令里只记引用和本地绝对路径 */
export interface PendingImage {
    name: string;
    type: string;
    size: number;
    file: string;
    path: string;
}
export interface PendingInstruction {
    id: string;
    content: string;
    createdAt: number;
    threadId?: string | undefined;
    images?: PendingImage[] | undefined;
}
export interface ConsumedInstruction extends PendingInstruction {
    consumedAt: number;
}
export declare const PendingInstructionStore: {
    /**
     * 添加一条临时指令到队列尾部
     */
    add(content: string, opts?: {
        threadId?: string | undefined;
        images?: PendingImage[] | undefined;
    }): PendingInstruction;
    /**
     * 列出当前 pending 队列（不消费、用于 web UI 显示）
     */
    list(): PendingInstruction[];
    /**
     * 列出 history（已被 agent 拿走的，最近 24h）
     */
    history(): ConsumedInstruction[];
    /**
     * agent 调用：原子地拿走全部 pending 指令，
     * 标记到 history，之后从 pending 中清空
     */
    consumeAll(): PendingInstruction[];
    /**
     * 钩子调用：只取走属于指定对话的 pending 指令，其余原样留在队列里。
     * 不带 threadId 的指令不会被取走（交给 check_pending_instructions / 下次汇报）。
     */
    consumeForThreads(threadIds: readonly string[]): PendingInstruction[];
    /** 是否有属于指定对话的 pending 指令（只读，不消费；钩子用来快速判断要不要往下走） */
    hasPendingForThreads(threadIds: readonly string[]): boolean;
    /**
     * 用户在 UI 上手动取消一条 pending（比如插错了）
     */
    cancel(id: string): boolean;
    /**
     * 清空 pending 队列（不动 history）
     */
    clearPending(): number;
};
//# sourceMappingURL=pending-instruction-store.d.ts.map