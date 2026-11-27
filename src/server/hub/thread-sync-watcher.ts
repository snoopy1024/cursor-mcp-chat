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

const DEFAULT_INTERVAL_MS = 3000;

export class ThreadSyncWatcher {
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: ThreadSyncWatcherDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.deps.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.timer.unref?.(); // 不要因为它而让进程退不出去
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 单次检查（公开给测试） */
  tick(): void {
    if (!this.deps.hasClients()) return;
    try {
      this.deps.sync();
    } catch {
      // 对账失败不影响主流程，下一轮再来
    }
  }
}
