/**
 * “执行中”的对话在 Cursor 里其实早就停了：读 Cursor 状态库里的运行状态，发现后把线程改成已结束
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CursorRunWatcher, type WatchedThread } from '../server/hub/cursor-run-watcher.js';
import { HubService } from '../server/hub/hub-service.js';
import { Liveness } from '../server/hub/liveness.js';
import { stopThread } from '../server/hub/thread-lifecycle.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { lookupRunState, parseRunState, type CursorRunState } from '../utils/cursor-run-state.js';

const CONV_RUNNING = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONV_DEAD = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-runstate-test-'));
  process.env['MCP_FEEDBACK_DATA_DIR'] = path.join(tmp, 'data');
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const hasSqliteCli = ((): boolean => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const itDb = hasSqliteCli ? test : test.skip;

/** 造一个长得像 Cursor 状态库的小数据库 */
function makeCursorDb(rows: Record<string, unknown>): string {
  const db = path.join(tmp, 'state.vscdb');
  const inserts = Object.entries(rows)
    .map(([id, v]) => `insert into cursorDiskKV values ('composerData:${id}', '${JSON.stringify(v).replace(/'/g, "''")}');`)
    .join('\n');
  execFileSync('sqlite3', [db, `create table cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);\n${inserts}`]);
  return db;
}

const NOW = 1_800_000_000_000;
const MIN = 60_000;

describe('parseRunState：解析 Cursor 状态库的查询输出', () => {
  test('有 unfinishedRunAt = 还在跑；没有 = 已结束', () => {
    expect(parseRunState('1795760552030|1795763922321')).toEqual({ running: true, checkpointAt: 1795763922321 });
    expect(parseRunState('|1795761141002\n')).toEqual({ running: false, checkpointAt: 1795761141002 });
    expect(parseRunState('|')).toEqual({ running: false, checkpointAt: undefined });
  });

  test('没有这条记录（空输出）/ 格式不对：不知道', () => {
    expect(parseRunState('')).toBeUndefined();
    expect(parseRunState(undefined)).toBeUndefined();
    expect(parseRunState('garbage')).toBeUndefined();
  });

  test('unfinishedRunAt 不是正数（0 / 乱码）不算在跑', () => {
    expect(parseRunState('0|123')?.running).toBe(false);
    expect(parseRunState('abc|123')?.running).toBe(false);
  });
});

describe('lookupRunState：真实读一个 Cursor 状态库', () => {
  itDb('在跑 / 已结束 / 没有记录 / ID 不合法', async () => {
    const db = makeCursorDb({
      [CONV_RUNNING]: { status: 'aborted', unfinishedRunAt: 1795760552030, conversationCheckpointLastUpdatedAt: 1795763922321 },
      [CONV_DEAD]: { status: 'completed', conversationCheckpointLastUpdatedAt: 1795761141002 }
    });

    // status 字段故意给了误导值：活着的对话也是 aborted，不能拿它判断
    expect(await lookupRunState(CONV_RUNNING, db)).toEqual({ running: true, checkpointAt: 1795763922321 });
    expect(await lookupRunState(CONV_DEAD, db)).toEqual({ running: false, checkpointAt: 1795761141002 });
    expect(await lookupRunState('33333333-cccc-4ccc-8ccc-cccccccccccc', db)).toBeUndefined();
    expect(await lookupRunState("x'; drop table cursorDiskKV; --", db)).toBeUndefined();
  });

  test('数据库不存在时安静地返回 undefined', async () => {
    expect(await lookupRunState(CONV_DEAD, path.join(tmp, 'nope.vscdb'))).toBeUndefined();
  });
});

describe('CursorRunWatcher：什么时候才算“停了”', () => {
  const stale: CursorRunState = { running: false, checkpointAt: NOW - 46 * MIN };

  function setup(state: () => CursorRunState | undefined, opts: { clients?: boolean; threads?: WatchedThread[] } = {}) {
    const stopped: string[] = [];
    let clients = opts.clients ?? true;
    let threads = opts.threads ?? [{ id: 't1', conversationId: CONV_DEAD }];
    const probes: string[] = [];
    const watcher = new CursorRunWatcher({
      hasClients: () => clients,
      candidates: () => threads,
      probe: async (id) => {
        probes.push(id);
        return state();
      },
      onStopped: (id) => stopped.push(id),
      now: () => NOW
    });
    return { watcher, stopped, probes, setClients: (v: boolean) => (clients = v), setThreads: (v: WatchedThread[]) => (threads = v) };
  }

  test('连续两次都没在跑、检查点也早就不动了：判定已停止', async () => {
    const { watcher, stopped } = setup(() => stale);
    await watcher.tick();
    expect(stopped).toEqual([]); // 一次不够：躲开两轮之间的短暂空档
    await watcher.tick();
    expect(stopped).toEqual(['t1']);
    await watcher.tick();
    await watcher.tick();
    expect(stopped).toEqual(['t1', 't1']); // 线程没被改走就会继续报，由调用方的状态变化让它退出候选
  });

  test('中间有一次还在跑：计数清零，不会误判', async () => {
    let s: CursorRunState = stale;
    const { watcher, stopped } = setup(() => s);
    await watcher.tick();
    s = { running: true, checkpointAt: NOW };
    await watcher.tick();
    s = stale;
    await watcher.tick();
    expect(stopped).toEqual([]);
    await watcher.tick();
    expect(stopped).toEqual(['t1']);
  });

  test('没在跑但检查点刚刷新过（Agent 很可能刚好在两轮之间）：不判停', async () => {
    const { watcher, stopped } = setup(() => ({ running: false, checkpointAt: NOW - 10_000 }));
    for (let i = 0; i < 5; i++) await watcher.tick();
    expect(stopped).toEqual([]);
  });

  test('没有检查点记录、也没在跑：算停了', async () => {
    const { watcher, stopped } = setup(() => ({ running: false, checkpointAt: undefined }));
    await watcher.tick();
    await watcher.tick();
    expect(stopped).toEqual(['t1']);
  });

  test('查不到（没装 sqlite3 / 库被锁 / 没有记录）：当作不知道，什么都不改', async () => {
    const { watcher, stopped } = setup(() => undefined);
    for (let i = 0; i < 5; i++) await watcher.tick();
    expect(stopped).toEqual([]);
  });

  test('查询抛错也不影响，下一轮继续', async () => {
    let boom = true;
    const stopped: string[] = [];
    const watcher = new CursorRunWatcher({
      hasClients: () => true,
      candidates: () => [{ id: 't1', conversationId: CONV_DEAD }],
      probe: async () => {
        if (boom) throw new Error('db locked');
        return stale;
      },
      onStopped: (id) => stopped.push(id),
      now: () => NOW
    });
    await watcher.tick();
    boom = false;
    await watcher.tick();
    await watcher.tick();
    expect(stopped).toEqual(['t1']);
  });

  test('没有网页连着：不查；对话不再是候选（状态变了）：计数清掉重新算', async () => {
    const { watcher, stopped, probes, setClients, setThreads } = setup(() => stale);
    setClients(false);
    await watcher.tick();
    expect(probes).toEqual([]);

    setClients(true);
    await watcher.tick(); // 1 次
    setThreads([]); // 线程不再是“执行中”
    await watcher.tick();
    setThreads([{ id: 't1', conversationId: CONV_DEAD }]);
    await watcher.tick(); // 重新从 1 次算起
    expect(stopped).toEqual([]);
    await watcher.tick();
    expect(stopped).toEqual(['t1']);
  });

  test('上一轮还没查完时，新的一轮直接跳过，不叠加', async () => {
    let release: (v: CursorRunState) => void = () => undefined;
    let calls = 0;
    const watcher = new CursorRunWatcher({
      hasClients: () => true,
      candidates: () => [{ id: 't1', conversationId: CONV_DEAD }],
      probe: () => {
        calls++;
        return new Promise<CursorRunState>((resolve) => (release = resolve));
      },
      onStopped: () => undefined,
      now: () => NOW
    });
    const first = watcher.tick();
    await watcher.tick(); // 被跳过
    expect(calls).toBe(1);
    release(stale);
    await first;
  });
});

describe('stopThread：落到线程数据上', () => {
  const attach = (hub: HubService, conversationId: string) =>
    hub.attachSession({ sessionId: `s-${conversationId.slice(0, 4)}`, workSummary: '汇报', title: conversationId.slice(0, 4), standby: false, conversationId });

  test('等你回复 -> 心跳 dead（状态不动）；执行中 -> 已结束；已结束 -> 不动', () => {
    const hub = new HubService(() => undefined, 'p');
    const waiting = attach(hub, CONV_RUNNING);
    expect(stopThread(waiting)?.status).toBe('waiting');
    expect(Liveness.read(waiting.id)?.state).toBe('dead');

    const working = attach(hub, CONV_DEAD);
    hub.markWorking(working.id);
    expect(stopThread(ThreadStore.get(working.id)!)?.status).toBe('ended');

    expect(stopThread(ThreadStore.get(working.id)!)).toBeUndefined();
  });
});

describe('端到端：对话早结束了，却被标成“执行中”', () => {
  itDb('排队指令被别的对话取走，把已结束的对话重新标成执行中 -> 监视器问 Cursor 后改回已结束，并推给页面', async () => {
    const db = makeCursorDb({
      // 这个对话在 Cursor 里早就结束了：没有 unfinishedRunAt，检查点 46 分钟前
      [CONV_DEAD]: { status: 'completed', conversationCheckpointLastUpdatedAt: Date.now() - 46 * MIN },
      // 另一个对话正在运行
      [CONV_RUNNING]: { status: 'aborted', unfinishedRunAt: Date.now() - 20 * MIN, conversationCheckpointLastUpdatedAt: Date.now() - 5_000 }
    });

    const events: Array<{ event: string; payload: any }> = [];
    const hub = new HubService((event, payload) => events.push({ event, payload }), 'test-process');
    const dead = hub.attachSession({ sessionId: 's-dead', workSummary: '汇报', title: '死对话', standby: false, conversationId: CONV_DEAD });
    const live = hub.attachSession({ sessionId: 's-live', workSummary: '汇报', title: '活对话', standby: false, conversationId: CONV_RUNNING });
    hub.markWorking(dead.id); // 排队指令被取走 -> 网页把它标成“执行中”
    hub.markWorking(live.id); // 活对话也在执行中，不能被误伤
    hub.list();
    events.length = 0;

    const watcher = new CursorRunWatcher({
      hasClients: () => true,
      candidates: () =>
        ThreadStore.list().flatMap((t) => (t.status === 'working' && t.conversationId ? [{ id: t.id, conversationId: t.conversationId }] : [])),
      probe: (id) => lookupRunState(id, db),
      onStopped: (id) => hub.markCursorStopped(id)
    });

    await watcher.tick();
    await watcher.tick();

    expect(ThreadStore.get(dead.id)?.status).toBe('ended');
    expect(ThreadStore.get(live.id)?.status).toBe('working');
    const pushed = events.filter((e) => e.event === 'hub:thread').map((e) => e.payload);
    expect(pushed.map((p) => p.id)).toEqual([dead.id]);
    expect(pushed[0]?.status).toBe('ended');
  });
});
