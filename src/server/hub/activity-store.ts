/**
 * 熔断计时的起点落盘。
 *
 * 熔断是「从这个对话的汇报弹出页面起，用户一直没响应满 1 小时」。起点原来只存在 MCP 进程的内存里，
 * 进程一重启（改配置、Cursor 重载 MCP、换新版本）所有对话的倒计时就一起回到 60:00，看起来像「一会儿又重置了」。
 * 这里把每个对话的起点（和没带对话信息的全局起点）存进数据目录，重启后接着算。
 *
 * 只管读写文件，不管「什么算一次响应」——那是 web-server 的事。
 */

import fs from 'fs';
import path from 'path';
import { getDataDir } from '../../utils/data-dir.js';
import { logger } from '../../utils/logger.js';

const FILE_NAME = 'thread-activity.json';
/** 连续操作时合并写盘，别每次都落一次文件 */
const SAVE_DELAY_MS = 2000;

export interface ActivityState {
  /** 没带对话信息的活动（旧版页面等）：对所有对话都算数。没有记录时为 undefined */
  global: number | undefined;
  /** 对话 ID -> 用户最近一次响应这个对话的时刻 */
  threads: Map<string, number>;
}

function filePath(): string {
  return path.join(getDataDir(), FILE_NAME);
}

function asTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 读出上次存的起点。文件不存在 / 损坏都当没有；已经被删掉的对话丢弃 */
export function loadActivity(isKnownThread: (threadId: string) => boolean): ActivityState {
  const state: ActivityState = { global: undefined, threads: new Map() };
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath(), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return state;
    const raw = parsed as { global?: unknown; threads?: unknown };
    state.global = asTime(raw.global);
    if (raw.threads && typeof raw.threads === 'object') {
      for (const [id, value] of Object.entries(raw.threads as Record<string, unknown>)) {
        const at = asTime(value);
        if (at !== undefined && isKnownThread(id)) state.threads.set(id, at);
      }
    }
  } catch {
    /* 没有文件或内容损坏：当作没有记录 */
  }
  return state;
}

/** 防抖写盘：调用 schedule() 标记「有变化」，2 秒后落盘；stop 时调 flush() 立刻落盘 */
export class ActivityWriter {
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly snapshot: () => { global: number; threads: ReadonlyMap<string, number> }) {}

  schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      const { global, threads } = this.snapshot();
      const fp = filePath();
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      const tmp = `${fp}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ global, threads: Object.fromEntries(threads) }), 'utf8');
      fs.renameSync(tmp, fp);
    } catch (error) {
      logger.warn('保存熔断计时起点失败（不影响使用）:', error);
    }
  }
}
