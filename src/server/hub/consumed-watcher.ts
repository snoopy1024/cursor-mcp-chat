/**
 * 监视“被别的进程取走的排队指令”
 *
 * 指令可能被 Cursor 钩子（独立进程）或另一个 MCP 进程取走，本进程不会收到任何回调，
 * 网页上的气泡就会一直停在“排队中”。这里定时对比共享队列文件里的已取走记录，
 * 发现新的就通知 hub 去更新气泡。
 *
 * 只在有网页连着时才处理：没人看的进程不必动手，页面之后连上来时第一轮就会补上
 * （hub.recordConsumed 是幂等的，重复处理不会产生重复提示）。
 */

import { PendingInstruction, PendingInstructionStore } from '../../utils/pending-instruction-store.js';

export interface ConsumedWatcherDeps {
  hasClients: () => boolean;
  onConsumed: (items: PendingInstruction[]) => void;
  intervalMs?: number;
}

const DEFAULT_INTERVAL_MS = 1500;

export class ConsumedWatcher {
  private timer: NodeJS.Timeout | undefined;
  private readonly seen = new Set<string>();

  constructor(private readonly deps: ConsumedWatcherDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.deps.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.timer.unref?.(); // 不要因为它而让进程退不出去
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 本进程自己取走的指令已经通知过了，不用再处理一遍 */
  markSeen(items: readonly PendingInstruction[]): void {
    for (const it of items) this.seen.add(it.id);
  }

  /** 单次检查（公开给测试） */
  tick(): void {
    if (!this.deps.hasClients()) return;
    const fresh = PendingInstructionStore.history().filter((h) => !this.seen.has(h.id));
    if (!fresh.length) return;
    this.markSeen(fresh);
    try {
      this.deps.onConsumed(fresh);
    } catch {
      // 更新气泡失败不影响主流程，下一次页面重连会重新加载
    }
  }
}
