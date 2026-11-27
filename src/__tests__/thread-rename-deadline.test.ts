import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { HubService, ThreadClock } from '../server/hub/hub-service.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { WebServer } from '../server/web-server.js';

// 对话线程会落盘：测试用临时目录，别污染真实数据
process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-rename-test-'));

const CONV_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeHub(clock?: ThreadClock) {
  const events: Array<{ event: string; payload: any }> = [];
  const hub = new HubService((event, payload) => events.push({ event, payload }), 'test-process', clock);
  return { hub, events };
}

describe('用户改对话标题', () => {
  test('改名后标题生效，并推给页面；空标题 / 不存在的对话被拒绝', () => {
    const { hub, events } = makeHub();
    const t = hub.attachSession({ sessionId: 's1', workSummary: '汇报', title: '原标题', standby: false });

    const renamed = hub.renameThread(t.id, '  我的   新标题 ');
    expect(renamed?.title).toBe('我的 新标题');
    expect(renamed?.userRenamed).toBe(true);
    expect(ThreadStore.get(t.id)?.title).toBe('我的 新标题');
    expect(events.filter((e) => e.event === 'hub:thread').pop()?.payload.title).toBe('我的 新标题');

    expect(hub.renameThread(t.id, '   ')).toBeUndefined();
    expect(hub.renameThread('t_not_exist', '随便')).toBeUndefined();
    expect(ThreadStore.get(t.id)?.title).toBe('我的 新标题');
  });

  test('过长的标题被截到 60 字', () => {
    const { hub } = makeHub();
    const t = hub.attachSession({ sessionId: 's2', workSummary: '汇报', title: '长标题测试', standby: false });
    expect(hub.renameThread(t.id, 'a'.repeat(200))?.title).toHaveLength(60);
  });

  test('改名后 Cursor 里的对话名再变，也不会盖掉用户起的名字', () => {
    const { hub } = makeHub();
    const t = hub.attachSession({
      sessionId: 's3',
      workSummary: '汇报',
      standby: false,
      conversationId: CONV_A,
      chatName: 'Cursor 里的名字'
    });
    expect(t.title).toBe('Cursor 里的名字');

    hub.renameThread(t.id, '我自己起的');
    hub.attachSession({ sessionId: 's4', workSummary: '再汇报', standby: false, conversationId: CONV_A, chatName: 'Cursor 里改了名字' });
    expect(ThreadStore.get(t.id)?.title).toBe('我自己起的');
  });

  test('改名后 AI 仍用原来的 title 汇报，依然归到同一个对话（不会新建一个）', () => {
    const { hub } = makeHub();
    const t = hub.attachSession({ sessionId: 's5', workSummary: '汇报', title: 'proj-alpha', standby: false });
    hub.renameThread(t.id, '完全不同的名字');

    const again = hub.attachSession({ sessionId: 's6', workSummary: '再汇报', title: 'proj-alpha', standby: false });
    expect(again.id).toBe(t.id);
  });
});

describe('熔断时刻（每个对话各自 1 小时）', () => {
  test('只有等你回复的线程带 deadlineAt；其他状态不带', () => {
    const clock: ThreadClock = { deadlineOf: () => 123456, touch: () => undefined };
    const { hub, events } = makeHub(clock);
    const t = hub.attachSession({ sessionId: 'd1', workSummary: '汇报', title: '计时对话 A', standby: false });

    expect(events.filter((e) => e.event === 'hub:thread').pop()?.payload.deadlineAt).toBe(123456);
    expect(hub.list().find((x) => x.id === t.id)?.deadlineAt).toBe(123456);

    hub.markWorking(t.id);
    expect(events.filter((e) => e.event === 'hub:thread').pop()?.payload.deadlineAt).toBeUndefined();
    expect(hub.list().find((x) => x.id === t.id)?.deadlineAt).toBeUndefined();
  });

  test('新汇报重置计时，续等（"."）不重置', () => {
    const touched: string[] = [];
    const clock: ThreadClock = { deadlineOf: () => 1, touch: (id) => touched.push(id) };
    const { hub } = makeHub(clock);

    const t = hub.attachSession({ sessionId: 'd2', workSummary: '汇报', title: '计时对话 B', standby: false });
    expect(touched).toEqual([t.id]);

    hub.attachSession({ sessionId: 'd3', workSummary: '.', title: '计时对话 B', standby: true });
    expect(touched).toEqual([t.id]); // 续等没有再次重置
  });

  test('用户回复发出后倒计时取消（对话进入工作中，不再带 deadlineAt），下一次新汇报重新开始', () => {
    const touched: string[] = [];
    const clock: ThreadClock = { deadlineOf: () => 5000, touch: (id) => touched.push(id) };
    const { hub } = makeHub(clock);
    const t = hub.attachSession({ sessionId: 'd4', workSummary: '汇报', title: '计时对话 C', standby: false });
    expect(hub.list().find((x) => x.id === t.id)?.deadlineAt).toBe(5000);

    hub.recordUserReply({ threadId: t.id, sessionId: 'd4', text: '好的' });
    expect(hub.list().find((x) => x.id === t.id)?.deadlineAt).toBeUndefined();

    hub.attachSession({ sessionId: 'd5', workSummary: '下一次汇报', title: '计时对话 C', standby: false });
    expect(touched).toEqual([t.id, t.id]); // 新汇报再次开始计时
    expect(hub.list().find((x) => x.id === t.id)?.deadlineAt).toBe(5000);
  });
});

describe('WebServer：每个对话各自计时', () => {
  let webServer: WebServer;
  const internals = () => webServer as any;
  const FUSE_MS: number = (WebServer as any).FUSE_IDLE_MS;

  beforeEach(async () => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    internals().openFeedbackPage = async () => undefined;
    // 去掉「服务启动时刻」这个全局兜底，才能单独看每个对话自己的计时
    internals().lastHumanActivityAt = 0;
    await webServer.start();
  });

  afterEach(async () => {
    await webServer.stop();
  });

  test('在 A 对话上有操作，不会延长 B 对话的熔断时刻', async () => {
    const a = await webServer.createFeedbackSession('A 的汇报', 300, { title: '对话 A' });
    const b = await webServer.createFeedbackSession('B 的汇报', 300, { title: '对话 B' });
    const threadA = internals().sessionStorage.getSession(a.session_id).threadId as string;
    const threadB = internals().sessionStorage.getSession(b.session_id).threadId as string;
    expect(threadA).not.toBe(threadB);

    // 两个对话的计时都从各自汇报弹出时开始，到点约为 1 小时后
    expect(internals().deadlineOf(threadA) - Date.now()).toBeGreaterThan(FUSE_MS - 5000);

    // 假装 B 的汇报是 30 分钟前弹出的
    internals().threadActivityAt.set(threadB, Date.now() - 30 * 60 * 1000);
    const bBefore = internals().deadlineOf(threadB);
    expect(bBefore - Date.now()).toBeLessThan(FUSE_MS - 29 * 60 * 1000);

    // 用户在 A 上操作：A 的时刻往后推，B 不变
    internals().threadActivityAt.set(threadA, Date.now() - 20 * 60 * 1000);
    const aBefore = internals().deadlineOf(threadA);
    internals().markHumanActivity(threadA);
    expect(internals().deadlineOf(threadA)).toBeGreaterThan(aBefore);
    expect(internals().deadlineOf(threadB)).toBe(bBefore);
  });

  test('A 对话满 1 小时无人响应只熔断 A，B 不受影响', async () => {
    const a = await webServer.createFeedbackSession('A 的汇报', 300, { title: '熔断 A' });
    const b = await webServer.createFeedbackSession('B 的汇报', 300, { title: '熔断 B' });
    const threadA = internals().sessionStorage.getSession(a.session_id).threadId as string;

    internals().threadActivityAt.set(threadA, Date.now() - FUSE_MS - 60 * 1000);
    internals().handleSessionTimeout(a.session_id);
    internals().handleSessionTimeout(b.session_id);

    expect(webServer.pollFeedback(a.session_id).feedback[0]?.text).toContain('任务结束');
    expect(webServer.pollFeedback(b.session_id).feedback[0]?.text).toContain('[待机]');
  });

  test('PATCH /api/threads/:id 改标题；GET /api/threads 给等你回复的对话带 deadlineAt', async () => {
    const snap = await webServer.createFeedbackSession('汇报', 300, { title: '接口测试对话' });
    const port = new URL(snap.feedback_url as string).port;
    const base = `http://127.0.0.1:${port}`;
    const threadId = internals().sessionStorage.getSession(snap.session_id).threadId as string;

    const list = (await (await fetch(`${base}/api/threads`)).json()) as { threads: Array<{ id: string; deadlineAt?: number }> };
    const row = list.threads.find((t) => t.id === threadId);
    expect(row?.deadlineAt).toBeGreaterThan(Date.now());

    const ok = await fetch(`${base}/api/threads/${threadId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '改好的标题' })
    });
    expect(ok.status).toBe(200);
    expect(ThreadStore.get(threadId)?.title).toBe('改好的标题');

    const empty = await fetch(`${base}/api/threads/${threadId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '  ' })
    });
    expect(empty.status).toBe(400);

    const missing = await fetch(`${base}/api/threads/t_nope`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x' })
    });
    expect(missing.status).toBe(404);
  });
});
