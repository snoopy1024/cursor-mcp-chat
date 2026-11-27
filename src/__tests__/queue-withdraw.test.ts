import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { WebServer } from '../server/web-server.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { ConsumedWatcher } from '../server/hub/consumed-watcher.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';

beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-withdraw-test-'));
});

describe('ConsumedWatcher：发现被别的进程（钩子）取走的指令', () => {
  const consumeOne = (text: string) => {
    const inst = PendingInstructionStore.add(text, { threadId: 't_x' });
    PendingInstructionStore.consumeForThreads(['t_x']);
    return inst;
  };

  // 记录 onConsumed 被调用时收到的指令 id（ESM 下没有全局 jest，手写个记录器）
  const recorder = () => {
    const calls: string[][] = [];
    return { calls, onConsumed: (items: { id: string }[]) => void calls.push(items.map((i) => i.id)) };
  };

  test('有网页连着时，新取走的指令只通知一次', () => {
    const { calls, onConsumed } = recorder();
    const watcher = new ConsumedWatcher({ hasClients: () => true, onConsumed });
    const inst = consumeOne('被钩子取走的');

    watcher.tick();
    watcher.tick();

    expect(calls).toEqual([[inst.id]]);
  });

  test('没有网页连着时不处理；页面连上后第一轮补上', () => {
    const { calls, onConsumed } = recorder();
    let online = false;
    const watcher = new ConsumedWatcher({ hasClients: () => online, onConsumed });
    consumeOne('没人看时被取走');

    watcher.tick();
    expect(calls).toHaveLength(0);

    online = true;
    watcher.tick();
    expect(calls).toHaveLength(1);
  });

  test('本进程自己取走并已通知过的指令（markSeen）不会再被重复通知', () => {
    const { calls, onConsumed } = recorder();
    const watcher = new ConsumedWatcher({ hasClients: () => true, onConsumed });
    const inst = consumeOne('我自己取走的');

    watcher.markSeen([inst]);
    watcher.tick();

    expect(calls).toHaveLength(0);
  });
});

describe('排队指令的撤回', () => {
  let webServer: WebServer;
  let baseUrl: string;

  beforeEach(async () => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    (webServer as any).openFeedbackPage = async () => undefined;
    await webServer.start();
    baseUrl = `http://localhost:${webServer.getPort()}`;
  });

  afterEach(async () => {
    await webServer.stop();
  });

  const queue = async (threadId: string, text: string) => {
    const res = await fetch(`${baseUrl}/api/threads/${threadId}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    return (await res.json()) as { success: boolean; id: string };
  };
  const withdraw = (threadId: string, pendingId: string) =>
    fetch(`${baseUrl}/api/threads/${threadId}/queue/${pendingId}`, { method: 'DELETE' });

  test('AI 还没取走：撤回成功，原文还给页面，队列清空，气泡标记已撤回', async () => {
    const thread = ThreadStore.create({ title: 't', titleSource: 'ai' });
    const { id } = await queue(thread.id, '先排一条');

    const res = await withdraw(thread.id, id);
    const body = (await res.json()) as { success: boolean; text: string };

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, text: '先排一条' });
    expect(PendingInstructionStore.list()).toHaveLength(0);
    const bubble = ThreadStore.messages(thread.id).find((m) => m.pendingId === id);
    expect(bubble?.withdrawn).toBe(true);
  });

  test('AI 已经取走：不能撤回（409），也不会把指令删掉', async () => {
    const thread = ThreadStore.create({ title: 't', titleSource: 'ai' });
    const { id } = await queue(thread.id, '马上被取走');
    PendingInstructionStore.consumeForThreads([thread.id]); // 模拟钩子取走

    const res = await withdraw(thread.id, id);

    expect(res.status).toBe(409);
    expect(PendingInstructionStore.history()).toHaveLength(1);
  });

  test('同一条指令撤回两次：第二次被拒绝', async () => {
    const thread = ThreadStore.create({ title: 't', titleSource: 'ai' });
    const { id } = await queue(thread.id, '撤回我');

    expect((await withdraw(thread.id, id)).status).toBe(200);
    expect((await withdraw(thread.id, id)).status).toBe(409);
  });

  test('对话或指令不存在：404', async () => {
    const thread = ThreadStore.create({ title: 't', titleSource: 'ai' });

    expect((await withdraw('t_nope', 'x')).status).toBe(404);
    expect((await withdraw(thread.id, 'nope')).status).toBe(404);
  });

  test('取走后只把气泡标记为已送达，不往聊天里插“AI 已取走”之类的系统提示；重复通知也不会重复推送', async () => {
    const thread = ThreadStore.create({ title: 't', titleSource: 'ai' });
    await queue(thread.id, '被取走');
    const taken = PendingInstructionStore.consumeForThreads([thread.id]);
    const hub = (webServer as any).hub;
    const original = hub.pushUpdate.bind(hub);
    let pushes = 0;
    hub.pushUpdate = (...args: unknown[]) => {
      pushes++;
      return original(...args);
    };

    hub.recordConsumed(taken);
    hub.recordConsumed(taken);
    hub.pushUpdate = original;

    expect(ThreadStore.messages(thread.id).filter((m) => m.role === 'system')).toHaveLength(0);
    expect(ThreadStore.messages(thread.id).find((m) => m.kind === 'queued')?.delivered).toBe(true);
    expect(pushes).toBe(1);
  });
});
