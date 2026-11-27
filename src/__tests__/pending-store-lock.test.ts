import fs from 'fs';
import os from 'os';
import path from 'path';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';

// 页面、MCP 工具、钩子在不同进程里改同一个队列文件，靠 mkdir 锁防止互相覆盖
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-lock-test-'));
  process.env['MCP_FEEDBACK_DATA_DIR'] = dir;
});

const lockPath = () => path.join(dir, 'pending-instructions.json.lock');

describe('排队存储：跨进程锁', () => {
  test('每次操作结束都会放锁，也不留下临时文件', () => {
    const inst = PendingInstructionStore.add('一条');
    PendingInstructionStore.cancel(inst.id);
    PendingInstructionStore.add('又一条', { threadId: 't' });
    PendingInstructionStore.consumeForThreads(['t']);
    PendingInstructionStore.clearPending();

    expect(fs.existsSync(lockPath())).toBe(false);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('持锁进程崩了留下的残锁（超过 5 秒）会被抢走，不会把队列卡死', () => {
    fs.mkdirSync(lockPath());
    const old = new Date(Date.now() - 30_000);
    fs.utimesSync(lockPath(), old, old);

    const started = Date.now();
    PendingInstructionStore.add('残锁之后照常入队');

    expect(Date.now() - started).toBeLessThan(2000);
    expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['残锁之后照常入队']);
    expect(fs.existsSync(lockPath())).toBe(false);
  });

  test('取走是一次性的：连续取两次，第二次拿不到同一条', () => {
    PendingInstructionStore.add('只能被取一次', { threadId: 't' });

    expect(PendingInstructionStore.consumeForThreads(['t'])).toHaveLength(1);
    expect(PendingInstructionStore.consumeForThreads(['t'])).toHaveLength(0);
  });
});
