import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { WebServer } from '../server/web-server.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';

beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-scope-test-'));
});

describe('排队指令只给它所属的对话（不串线）', () => {
  test('consumeFor：取走这几个对话的 + 没有归属的，别的对话的原样留着', () => {
    PendingInstructionStore.add('给 A', { threadId: 'a' });
    PendingInstructionStore.add('给 B', { threadId: 'b' });
    PendingInstructionStore.add('没有归属');

    const taken = PendingInstructionStore.consumeFor(['a']);

    expect(taken.map((t) => t.content)).toEqual(['给 A', '没有归属']);
    expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B']);
  });

  test('consumeFor：传空列表只取没有归属的', () => {
    PendingInstructionStore.add('给 A', { threadId: 'a' });
    PendingInstructionStore.add('没有归属');

    expect(PendingInstructionStore.consumeFor([]).map((t) => t.content)).toEqual(['没有归属']);
    expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 A']);
  });

  test('dropForThread：只丢这个对话还在排队的指令，已取走的归档不动', () => {
    PendingInstructionStore.add('A 已取走', { threadId: 'a' });
    PendingInstructionStore.consumeForThreads(['a']);
    PendingInstructionStore.add('A 还在排队', { threadId: 'a' });
    PendingInstructionStore.add('B 还在排队', { threadId: 'b' });

    expect(PendingInstructionStore.dropForThread('a')).toBe(1);
    expect(PendingInstructionStore.dropForThread('a')).toBe(0);

    expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['B 还在排队']);
    expect(PendingInstructionStore.history().map((h) => h.content)).toEqual(['A 已取走']);
  });

  describe('服务端', () => {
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

    const mkThread = (title: string) => ThreadStore.create({ title, titleSource: 'ai', aiTitle: title });

    test('对话 A 发新汇报：只带走 A 的指令，B 的留在队列里，B 的气泡不变', async () => {
      const a = mkThread('A');
      const b = mkThread('B');
      const hub = (webServer as any).hub;
      hub.queueInstruction({ threadId: a.id, text: '给 A 的' });
      hub.queueInstruction({ threadId: b.id, text: '给 B 的' });

      const snapshot = await webServer.createFeedbackSession('A 的汇报', 300, { title: 'A' });

      expect(snapshot.status).toBe('completed');
      expect(snapshot.feedback[0]?.text).toContain('给 A 的');
      expect(snapshot.feedback[0]?.text).not.toContain('给 B 的');
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B 的']);
      expect(ThreadStore.messages(b.id).find((m) => m.kind === 'queued')?.delivered).toBe(false);
    });

    test('check_pending_instructions 传 title：只取那个对话的', () => {
      const a = mkThread('A');
      const b = mkThread('B');
      const hub = (webServer as any).hub;
      hub.queueInstruction({ threadId: a.id, text: '给 A 的' });
      hub.queueInstruction({ threadId: b.id, text: '给 B 的' });

      const taken = webServer.takePendingInstructions(' a '); // 标题不区分大小写、忽略首尾空格

      expect(taken.map((t) => t.content)).toEqual(['给 A 的']);
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B 的']);
      expect(ThreadStore.messages(a.id).find((m) => m.kind === 'queued')?.delivered).toBe(true);
      expect(ThreadStore.messages(b.id).find((m) => m.kind === 'queued')?.delivered).toBe(false);
    });

    test('check_pending_instructions 标题对不上任何对话：不取任何对话的指令', () => {
      const a = mkThread('A');
      (webServer as any).hub.queueInstruction({ threadId: a.id, text: '给 A 的' });

      expect(webServer.takePendingInstructions('不存在的标题')).toHaveLength(0);
      expect(PendingInstructionStore.list()).toHaveLength(1);
    });

    test('check_pending_instructions 不传 title：只取本进程汇报过的对话，没汇报过的（别的窗口的）不碰', async () => {
      const mine = mkThread('我');
      const other = mkThread('别的窗口');
      const hub = (webServer as any).hub;
      hub.queueInstruction({ threadId: mine.id, text: '给我的' });
      hub.queueInstruction({ threadId: other.id, text: '给别人的' });

      // 本进程还没汇报过任何对话：谁的都不取
      expect(webServer.takePendingInstructions()).toHaveLength(0);

      // 我汇报一次（这次会话会立即带走 mine 的指令，所以先把它重新排上）
      await webServer.createFeedbackSession('汇报', 300, { title: '我' });
      hub.queueInstruction({ threadId: mine.id, text: '汇报后又排的' });

      expect(webServer.takePendingInstructions().map((t) => t.content)).toEqual(['汇报后又排的']);
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给别人的']);
    });

    test('没有归属的指令：谁来取都行（老接口 / 命令行加的）', () => {
      PendingInstructionStore.add('没有归属');

      expect(webServer.takePendingInstructions('随便').map((t) => t.content)).toEqual(['没有归属']);
    });

    test('删除对话：它还在排队的指令一起清掉，别的对话的不受影响', async () => {
      const a = mkThread('A');
      const b = mkThread('B');
      const hub = (webServer as any).hub;
      hub.queueInstruction({ threadId: a.id, text: '给 A 的' });
      hub.queueInstruction({ threadId: b.id, text: '给 B 的' });

      const res = await fetch(`${baseUrl}/api/threads/${a.id}`, { method: 'DELETE' });

      expect(res.status).toBe(200);
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B 的']);
    });

    test('对账来晚了：对话已经弹出新汇报在等你回复时，只标记气泡已送达，不会把它拉回“执行中”', () => {
      const t = mkThread('A');
      const hub = (webServer as any).hub;
      hub.queueInstruction({ threadId: t.id, text: '被钩子取走的' });
      const taken = PendingInstructionStore.consumeForThreads([t.id]);
      ThreadStore.update(t.id, { status: 'waiting', waitingSessionId: 's_new' }); // 之后 AI 又汇报了

      hub.recordConsumed(taken);

      expect(ThreadStore.messages(t.id).find((m) => m.kind === 'queued')?.delivered).toBe(true);
      expect(ThreadStore.get(t.id)).toMatchObject({ status: 'waiting', waitingSessionId: 's_new' });
    });

    test('取走时对话显示“已结束”（比如钩子判定停了、AI 又动起来）：回到“执行中”', () => {
      const t = mkThread('A');
      const hub = (webServer as any).hub;
      hub.queueInstruction({ threadId: t.id, text: '指令' });
      ThreadStore.update(t.id, { status: 'ended' });

      hub.recordConsumed(PendingInstructionStore.consumeForThreads([t.id]));

      expect(ThreadStore.get(t.id)?.status).toBe('working');
    });
  });
});
