/**
 * 用户临时指令存储（FIFO）
 *
 * 设计：
 *   - 使用 JSON 文件，跨进程共享（多个 Cursor 窗口 / NSSM 服务都能看到同一份）
 *   - check 时立即从 pending 队列中取出（避免 agent 看到旧任务以为还要做）
 *   - 取出后归档到 history 文件，保留 24h，方便用户回查
 *   - 文件读写带简易锁防并发损坏
 */

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { logger } from './logger.js';
import { getDataDir as resolveDataDir } from './data-dir.js';

/** 排队指令带的图片：文件存在对话目录里，指令里只记引用和本地绝对路径 */
export interface PendingImage {
  name: string;
  type: string;
  size: number;
  file: string; // 对话目录里的文件名（页面用它拼 url）
  path: string; // 本地绝对路径（钩子注入时告诉 AI 用 Read 读）
}

export interface PendingInstruction {
  id: string;
  content: string; // 只有图片时可以为空
  createdAt: number;
  threadId?: string | undefined; // 来自聊天页时记录所属对话
  images?: PendingImage[] | undefined;
}

export interface ConsumedInstruction extends PendingInstruction {
  consumedAt: number;
}

interface StoreFile {
  pending: PendingInstruction[];
  history: ConsumedInstruction[];
}

const HISTORY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CONTENT_LEN = 4000;

const getDataDir = resolveDataDir;

function getFilePath(): string {
  return path.join(getDataDir(), 'pending-instructions.json');
}

function ensureDir(): void {
  const dir = getDataDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readStore(): StoreFile {
  try {
    ensureDir();
    const fp = getFilePath();
    if (!fs.existsSync(fp)) return { pending: [], history: [] };
    const raw = fs.readFileSync(fp, 'utf8');
    if (!raw.trim()) return { pending: [], history: [] };
    const parsed = JSON.parse(raw) as Partial<StoreFile>;
    return {
      pending: Array.isArray(parsed.pending) ? parsed.pending : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
    };
  } catch (e) {
    logger.warn(`PendingInstructionStore.readStore failed: ${(e as Error).message}`);
    return { pending: [], history: [] };
  }
}

function writeStore(store: StoreFile): void {
  ensureDir();
  const fp = getFilePath();
  // 写到临时文件再 rename，别的进程永远读不到写了一半的文件；
  // 临时文件名带进程号，多个进程同时写也不会互相踩
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
}

// ---- 跨进程锁（mkdir 是原子的：谁建成目录谁拿到锁）----
const LOCK_STALE_MS = 5_000; // 持锁进程崩了留下的残锁，超过这个时间就抢过来
const LOCK_WAIT_MS = 3_000; // 最多等这么久；等不到也照常往下做，宁可小概率竞争也不卡死、不丢指令

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 在锁内做“读 → 改 → 写”。
 * 页面（入队/撤回）、MCP 工具、钩子分别在不同进程里改同一个文件，
 * 不加锁的话，后写的会把先写的覆盖掉（指令丢失或被重复取走）。
 */
function withLock<T>(fn: () => T): T {
  ensureDir();
  const lockDir = `${getFilePath()}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let held = false;

  while (!held) {
    try {
      fs.mkdirSync(lockDir);
      held = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') break; // 目录不可写之类：别卡住，照常往下做
      try {
        if (Date.now() - fs.statSync(lockDir).mtimeMs > LOCK_STALE_MS) fs.rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // 刚好被释放了，直接重试
      }
      if (Date.now() > deadline) break;
      sleepSync(3);
    }
  }

  try {
    return fn();
  } finally {
    if (held) {
      try {
        fs.rmdirSync(lockDir);
      } catch {
        // 已被当作残锁清掉，无所谓
      }
    }
  }
}

function pruneHistory(store: StoreFile): void {
  const cutoff = Date.now() - HISTORY_TTL_MS;
  store.history = store.history.filter((h) => h.consumedAt >= cutoff);
}

/** 按条件从 pending 里取走一批指令（FIFO），归档到 history，其余保留 */
function takePending(match: (p: PendingInstruction) => boolean): PendingInstruction[] {
  return withLock(() => {
    const store = readStore();
    const taken = store.pending.filter(match);
    if (!taken.length) return [];
    const now = Date.now();
    const takenIds = new Set(taken.map((p) => p.id));
    store.history = store.history.concat(taken.map((p) => ({ ...p, consumedAt: now })));
    store.pending = store.pending.filter((p) => !takenIds.has(p.id));
    pruneHistory(store);
    writeStore(store);
    return taken;
  });
}

export const PendingInstructionStore = {
  /**
   * 添加一条临时指令到队列尾部
   */
  add(content: string, opts?: { threadId?: string | undefined; images?: PendingImage[] | undefined }): PendingInstruction {
    const trimmed = (content || '').trim().slice(0, MAX_CONTENT_LEN);
    const images = opts?.images?.length ? opts.images : undefined;
    if (!trimmed && !images) {
      throw new Error('Instruction content is empty');
    }
    const inst: PendingInstruction = {
      id: randomUUID(),
      content: trimmed,
      createdAt: Date.now(),
      threadId: opts?.threadId,
      images,
    };
    withLock(() => {
      const store = readStore();
      store.pending.push(inst);
      pruneHistory(store);
      writeStore(store);
    });
    return inst;
  },

  /**
   * 列出当前 pending 队列（不消费、用于 web UI 显示）
   */
  list(): PendingInstruction[] {
    return readStore().pending.slice();
  },

  /**
   * 列出 history（已被 agent 拿走的，最近 24h）
   */
  history(): ConsumedInstruction[] {
    return readStore().history.slice();
  },

  /**
   * 钩子调用：只取走属于指定对话的 pending 指令，其余原样留在队列里。
   * 不带 threadId 的指令不会被取走（交给 check_pending_instructions / 下次汇报）。
   */
  consumeForThreads(threadIds: readonly string[]): PendingInstruction[] {
    const wanted = new Set(threadIds);
    return takePending((p) => !!p.threadId && wanted.has(p.threadId));
  },

  /**
   * AI 主动取（check_pending_instructions / 新汇报）：取走属于这些对话的指令，外加没有归属的指令（谁来取都行）。
   * 别的对话的指令原样留着——它们是对另一个 AI 说的，让这个 AI 取走就串线了。
   */
  consumeFor(threadIds: readonly string[]): PendingInstruction[] {
    const wanted = new Set(threadIds);
    return takePending((p) => !p.threadId || wanted.has(p.threadId));
  },

  /** 对话被删掉了：它还在排队的指令一起丢掉，免得以后被别的对话的 AI 取走。返回丢掉几条 */
  dropForThread(threadId: string): number {
    return withLock(() => {
      const store = readStore();
      const before = store.pending.length;
      store.pending = store.pending.filter((p) => p.threadId !== threadId);
      const dropped = before - store.pending.length;
      if (!dropped) return 0;
      pruneHistory(store);
      writeStore(store);
      return dropped;
    });
  },

  /** 是否有属于指定对话的 pending 指令（只读，不消费；钩子用来快速判断要不要往下走） */
  hasPendingForThreads(threadIds: readonly string[]): boolean {
    const wanted = new Set(threadIds);
    return readStore().pending.some((p) => !!p.threadId && wanted.has(p.threadId));
  },

  /**
   * 用户在 UI 上手动取消一条 pending（比如插错了）
   */
  cancel(id: string): boolean {
    return withLock(() => {
      const store = readStore();
      const before = store.pending.length;
      store.pending = store.pending.filter((p) => p.id !== id);
      if (store.pending.length === before) return false;
      pruneHistory(store);
      writeStore(store);
      return true;
    });
  },

  /**
   * 清空 pending 队列（不动 history）
   */
  clearPending(): number {
    return withLock(() => {
      const store = readStore();
      const n = store.pending.length;
      store.pending = [];
      pruneHistory(store);
      writeStore(store);
      return n;
    });
  },
};
