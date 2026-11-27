/**
 * 定时对账线程状态
 *
 * 线程状态可能被本进程之外的东西改掉：stop 钩子判定对话已结束、另一个 MCP 进程、
 * AI 被中止后“还在等”的心跳过期。本进程收不到任何回调，这里定时调用 hub.syncExternal()，
 * 有变化就补推给页面。只在有网页连着时才处理。
 */
export interface ThreadSyncWatcherDeps {
    hasClients: () => boolean;
    sync: () => void;
    intervalMs?: number;
}
export declare class ThreadSyncWatcher {
    private readonly deps;
    private timer;
    constructor(deps: ThreadSyncWatcherDeps);
    start(): void;
    stop(): void;
    /** 单次检查（公开给测试） */
    tick(): void;
}
//# sourceMappingURL=thread-sync-watcher.d.ts.map