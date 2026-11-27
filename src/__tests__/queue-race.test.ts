import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { WebServer } from '../server/web-server.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { Liveness } from '../server/hub/liveness.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';

beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-race-test-'));
});

describe('排队指令的时序问题', () => {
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

  describe('指令到服务端时 AI 已经汇报、正在等回复（点 ↑ 的同时 AI 汇报了）', () => {
    test('直接当作这次会话的回复送过去，不留在“排队中”', async () => {
      const snapshot = await webServer.createFeedbackSession('汇报', 300, { title: 'A' });
      const thread = ThreadStore.findByTitle('A')!;
      expect(thread.status).toBe('waiting');

      const { success } = await queue(thread.id, '补充一条');

      expect(success).toBe(true);
      const polled = webServer.pollFeedback(snapshot.session_id);
      expect(polled.status).toBe('completed');
      expect(polled.feedback[0]?.text).toContain('补充一条');
      expect(PendingInstructionStore.list()).toHaveLength(0);
      expect(ThreadStore.messages(thread.id).find((m) => m.kind === 'queued')?.delivered).toBe(true);
      expect(ThreadStore.get(thread.id)?.status).toBe('working');
    });

    test('AI 已经不在等了（心跳判定已停）：不送过去，留在队列里等它回来取', async () => {
      const snapshot = await webServer.createFeedbackSession('汇报', 300, { title: 'A' });
      const thread = ThreadStore.findByTitle('A')!;
      Liveness.beat(thread.id, 'dead');

      await queue(thread.id, '没人收');

      expect(webServer.pollFeedback(snapshot.session_id).status).toBe('waiting');
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['没人收']);
      expect(ThreadStore.messages(thread.id).find((m) => m.kind === 'queued')?.delivered).toBe(false);
    });

    test('对话在“执行中”（没有等待中的会话）：照常排队', async () => {
      const thread = ThreadStore.create({ title: 'W', titleSource: 'ai', aiTitle: 'W' });

      await queue(thread.id, '照常排队');

      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['照常排队']);
      expect(ThreadStore.get(thread.id)?.status).toBe('working');
    });

    test('别的对话的指令不会被顺带送走', async () => {
      await webServer.createFeedbackSession('汇报', 300, { title: 'A' });
      const a = ThreadStore.findByTitle('A')!;
      const other = ThreadStore.create({ title: 'B', titleSource: 'ai', aiTitle: 'B' });
      PendingInstructionStore.add('给 B 的', { threadId: other.id });

      await queue(a.id, '给 A 的');

      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B 的']);
    });
  });

  describe('补记旧账', () => {
    test('页面没开时钩子取走的指令、对话后来结束了：页面连上来补记只改气泡，不会把已结束的对话拉回“执行中”', async () => {
      const thread = ThreadStore.create({ title: 'E', titleSource: 'ai', aiTitle: 'E' });
      const hub = (webServer as any).hub;
      await queue(thread.id, '早就被取走的');
      const [taken] = PendingInstructionStore.consumeForThreads([thread.id]);
      ThreadStore.update(thread.id, { status: 'ended' });

      hub.recordConsumed([{ ...taken!, consumedAt: Date.now() - 10 * 60 * 1000 }]);

      expect(ThreadStore.messages(thread.id).find((m) => m.kind === 'queued')?.delivered).toBe(true);
      expect(ThreadStore.get(thread.id)?.status).toBe('ended');
    });

    test('刚刚取走的（对账只隔 1.5 秒）：对话显示已结束也会回到“执行中”', async () => {
      const thread = ThreadStore.create({ title: 'E', titleSource: 'ai', aiTitle: 'E' });
      const hub = (webServer as any).hub;
      await queue(thread.id, '刚被取走的');
      const [taken] = PendingInstructionStore.consumeForThreads([thread.id]);
      ThreadStore.update(thread.id, { status: 'ended' });

      hub.recordConsumed([{ ...taken!, consumedAt: Date.now() - 2000 }]);

      expect(ThreadStore.get(thread.id)?.status).toBe('working');
    });
  });

  test('撤回之后，列表悬停提示里的“最后一句话”不再是撤回的内容', async () => {
    const thread = ThreadStore.create({ title: 'P', titleSource: 'ai', aiTitle: 'P' });
    ThreadStore.append(thread.id, { role: 'ai', kind: 'report', text: '这是 AI 的汇报' });
    const { id } = await queue(thread.id, '这条马上撤回');
    expect(ThreadStore.get(thread.id)?.preview).toBe('这条马上撤回');

    await fetch(`${baseUrl}/api/threads/${thread.id}/queue/${id}`, { method: 'DELETE' });

    expect(ThreadStore.get(thread.id)?.preview).toBe('这是 AI 的汇报');
  });
});
