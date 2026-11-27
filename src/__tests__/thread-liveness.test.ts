/**
 * 对话“还活着吗”：心跳状态机、hub 视图里的 alive、对账推送、
 * wait_feedback 的心跳 / 被取消，以及 stop / postToolUse 钩子对网页状态的回写
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { HubService } from '../server/hub/hub-service.js';
import { ALIVE_WINDOW_MS, Liveness, isAlive } from '../server/hub/liveness.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { WebServer } from '../server/web-server.js';
import { markActive, markStopped } from '../hooks/thread-activity.js';
import { resumeFor } from '../hooks/stop-hook.js';
import { offlineReason, presence } from '../static/js/core/thread-state.js';

beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-live-test-'));
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function makeHub() {
  const events: Array<{ event: string; payload: any }> = [];
  const hub = new HubService((event, payload) => events.push({ event, payload }), 'test-process');
  return { hub, events };
}

const attach = (hub: HubService, conversationId = 'conv-1', sessionId = 'sess-A') =>
  hub.attachSession({ sessionId, workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId });

const hookPayload = (conversationId: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: 'stop',
  status: 'completed',
  loop_count: 0,
  conversation_id: conversationId,
  workspace_roots: ['/Users/k/Downloads/cursor-feedback'],
  ...extra
});

describe('isAlive：心跳状态机', () => {
  const T = 1_000_000;

  test('没有心跳记录：不知道，按活着处理（不误伤旧数据 / 旧版本进程）', () => {
    expect(isAlive(undefined, T)).toBe(true);
  });

  test('等待中：窗口内活着，漏掉几次心跳后判定不在了', () => {
    expect(isAlive({ state: 'waiting', ts: T }, T + ALIVE_WINDOW_MS.waiting - 1)).toBe(true);
    expect(isAlive({ state: 'waiting', ts: T }, T + ALIVE_WINDOW_MS.waiting)).toBe(false);
  });

  test('等待正常返回（idle）：给 AI 一段时间再来等', () => {
    expect(isAlive({ state: 'idle', ts: T }, T + 30_000)).toBe(true);
    expect(isAlive({ state: 'idle', ts: T }, T + ALIVE_WINDOW_MS.idle)).toBe(false);
  });

  test('等待被取消（aborted）：只留一小段缓冲，Cursor 到点重发的话来得及接上', () => {
    expect(isAlive({ state: 'aborted', ts: T }, T + 5_000)).toBe(true);
    expect(isAlive({ state: 'aborted', ts: T }, T + ALIVE_WINDOW_MS.aborted)).toBe(false);
    expect(ALIVE_WINDOW_MS.aborted).toBeLessThan(ALIVE_WINDOW_MS.waiting);
  });

  test('钩子明确告知结束（dead）：没有缓冲，立刻不在', () => {
    expect(isAlive({ state: 'dead', ts: T }, T)).toBe(false);
  });
});

describe('Liveness 心跳文件', () => {
  test('写入 / 读取 / 清除；非法线程 ID 被忽略；坏文件按不知道处理', () => {
    Liveness.beat('t_abc', 'waiting', 123);
    expect(Liveness.read('t_abc')).toEqual({ state: 'waiting', ts: 123 });

    Liveness.clear('t_abc');
    expect(Liveness.read('t_abc')).toBeUndefined();

    Liveness.beat('../evil', 'dead'); // 目录穿越：不能写出去
    expect(Liveness.read('../evil')).toBeUndefined();

    const dir = path.join(process.env['MCP_FEEDBACK_DATA_DIR']!, 'threads');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 't_bad.alive'), '{ not json');
    expect(Liveness.read('t_bad')).toBeUndefined();
    expect(Liveness.isAlive('t_bad')).toBe(true);
  });
});

describe('hub：线程视图里的 alive 与对账推送', () => {
  test('AI 刚汇报完：alive=true；心跳被钩子标成 dead：alive=false', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    expect(hub.view(t).alive).toBe(true);

    Liveness.beat(t.id, 'dead');
    expect(hub.view(ThreadStore.get(t.id)!).alive).toBe(false);
  });

  test('只有“等你回复”的线程带 alive', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    hub.markWorking(t.id);
    expect('alive' in hub.view(ThreadStore.get(t.id)!)).toBe(false);
  });

  test('syncExternal：心跳过期 / 别的进程改了状态才推；没变化不重复推；头一次见到只记录', () => {
    const { hub, events } = makeHub();
    const t = attach(hub);
    hub.list(); // 页面加载：记下当前状态
    events.length = 0;

    hub.syncExternal();
    expect(events).toHaveLength(0);

    Liveness.beat(t.id, 'dead');
    hub.syncExternal();
    const pushed = events.filter((e) => e.event === 'hub:thread');
    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.payload.alive).toBe(false);

    hub.syncExternal();
    expect(events.filter((e) => e.event === 'hub:thread')).toHaveLength(1);

    // AI 重新来等：恢复
    Liveness.beat(t.id, 'waiting');
    hub.syncExternal();
    const last = events.filter((e) => e.event === 'hub:thread').pop();
    expect(last?.payload.alive).toBe(true);
  });

  test('syncExternal：其它进程把线程改成已结束，也能推给页面', () => {
    const { hub, events } = makeHub();
    const t = attach(hub);
    hub.list();
    events.length = 0;

    ThreadStore.update(t.id, { status: 'ended', statusSince: Date.now() + 1 });
    hub.syncExternal();
    expect(events.find((e) => e.event === 'hub:thread')?.payload.status).toBe('ended');
  });

  test('删除线程时一并清掉心跳文件', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    expect(Liveness.read(t.id)).toBeDefined();
    hub.removeThread(t.id);
    expect(Liveness.read(t.id)).toBeUndefined();
  });
});

describe('stop / postToolUse 钩子把对话状态回写给网页', () => {
  test('对话还在等、AI 被中止：心跳标成 dead，网页立刻知道不在了', () => {
    const { hub } = makeHub();
    const t = attach(hub);

    markStopped(hookPayload('conv-1', { status: 'aborted' }));

    expect(Liveness.read(t.id)?.state).toBe('dead');
    expect(hub.view(ThreadStore.get(t.id)!).alive).toBe(false);
    expect(ThreadStore.get(t.id)?.status).toBe('waiting'); // 状态不动，AI 重新来等就能恢复
  });

  test('线程显示“AI 执行中”、这一轮结束：改成已结束', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    hub.markWorking(t.id);

    markStopped(hookPayload('conv-1'));

    expect(ThreadStore.get(t.id)?.status).toBe('ended');
  });

  test('别的对话的钩子不会动这个线程', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    hub.markWorking(t.id);

    markStopped(hookPayload('conv-OTHER'));

    expect(ThreadStore.get(t.id)?.status).toBe('working');
  });

  test('stop 钩子端到端：叫回 AI 时不标记；不叫（被中止）时标记', () => {
    const { hub } = makeHub();
    const t = attach(hub);

    expect(resumeFor(hookPayload('conv-1'))).not.toBeNull(); // 还在等：叫回去，不该标 dead
    expect(Liveness.read(t.id)?.state).toBe('idle');

    expect(resumeFor(hookPayload('conv-1', { status: 'aborted' }))).toBeNull();
    markStopped(hookPayload('conv-1', { status: 'aborted' }));
    expect(Liveness.read(t.id)?.state).toBe('dead');
  });

  test('已结束的对话里 AI 又动起来了（用户在 Cursor 发了新消息）：回到执行中', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    hub.markWorking(t.id);
    markStopped(hookPayload('conv-1'));
    expect(ThreadStore.get(t.id)?.status).toBe('ended');

    markActive({ hook_event_name: 'postToolUse', tool_name: 'Read', conversation_id: 'conv-1' });

    expect(ThreadStore.get(t.id)?.status).toBe('working');
  });

  test('汇报类工具不算“动起来了”（collect_feedback 自己会把线程拉回等待）', () => {
    const { hub } = makeHub();
    const t = attach(hub);
    hub.markWorking(t.id);
    markStopped(hookPayload('conv-1'));

    markActive({ hook_event_name: 'postToolUse', tool_name: 'mcp__collect_feedback', conversation_id: 'conv-1' });

    expect(ThreadStore.get(t.id)?.status).toBe('ended');
  });
});

describe('wait_feedback：心跳与取消', () => {
  let webServer: WebServer;

  beforeEach(async () => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    (webServer as any).openFeedbackPage = async () => undefined;
    await webServer.start();
  });

  afterEach(async () => {
    await webServer.stop();
  });

  const threadOf = (sessionId: string): string =>
    (webServer as any).sessionStorage.getSession(sessionId).threadId as string;

  test('阻塞等待期间心跳是 waiting；正常返回后是 idle（马上会再来等）', async () => {
    const snap = await webServer.createFeedbackSession('心跳测试', 300);
    const threadId = threadOf(snap.session_id);

    const waiting = webServer.waitForFeedback(snap.session_id, 1);
    await wait(20);
    expect(Liveness.read(threadId)?.state).toBe('waiting');

    const result = await waiting;
    expect(result.status).toBe('waiting');
    expect(Liveness.read(threadId)?.state).toBe('idle');
  });

  test('等待被取消（Cursor 点了停止）：立刻收口，并记为 aborted', async () => {
    const snap = await webServer.createFeedbackSession('取消测试', 300);
    const threadId = threadOf(snap.session_id);
    const ac = new AbortController();

    const startedAt = Date.now();
    const waiting = webServer.waitForFeedback(snap.session_id, 60, ac.signal);
    await wait(20);
    ac.abort();
    await waiting;

    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(Liveness.read(threadId)?.state).toBe('aborted');
    // 会话本身还在等：之后 AI 重新来等（比如用户在 Cursor 里发了消息）就能接上
    expect((webServer as any).sessionStorage.getSession(snap.session_id).status).toBe('waiting');
  });

  test('已经被取消的调用：不阻塞，直接收口', async () => {
    const snap = await webServer.createFeedbackSession('已取消测试', 300);
    const ac = new AbortController();
    ac.abort();

    const startedAt = Date.now();
    await webServer.waitForFeedback(snap.session_id, 60, ac.signal);

    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(Liveness.read(threadOf(snap.session_id))?.state).toBe('aborted');
  });

  test('被中止后 AI 重新来等：心跳恢复为 waiting，页面据此重新启用发送', async () => {
    const snap = await webServer.createFeedbackSession('恢复测试', 300);
    const threadId = threadOf(snap.session_id);
    Liveness.beat(threadId, 'dead'); // 钩子判定对话结束

    const waiting = webServer.waitForFeedback(snap.session_id, 1);
    await wait(20);

    expect(Liveness.isAlive(threadId)).toBe(true);
    await waiting;
  });

  test('poll_feedback 也算 AI 还在：续一次心跳', async () => {
    const snap = await webServer.createFeedbackSession('poll 测试', 300);
    const threadId = threadOf(snap.session_id);
    Liveness.beat(threadId, 'aborted', Date.now() - 60_000);
    expect(Liveness.isAlive(threadId)).toBe(false);

    webServer.touchSessionAlive(snap.session_id);

    expect(Liveness.isAlive(threadId)).toBe(true);
  });
});

describe('前端状态：什么时候该把发送按钮置灰', () => {
  test('等你回复且 AI 还在：可以发；alive=false：已停止；旧版本服务端没给 alive：照常可发', () => {
    expect(offlineReason({ status: 'waiting', alive: true })).toBeNull();
    expect(offlineReason({ status: 'waiting', alive: false })).toBe('stopped');
    expect(offlineReason({ status: 'waiting' })).toBeNull();
  });

  test('已结束：不可发；AI 工作中：可排队', () => {
    expect(offlineReason({ status: 'ended' })).toBe('ended');
    expect(offlineReason({ status: 'working', statusSince: Date.now() })).toBeNull();
    expect(offlineReason(undefined)).toBeNull();
  });

  test('列表状态：AI 已停止的“等你回复”不再显示成待回复', () => {
    expect(presence({ status: 'waiting', alive: true })).toBe('result');
    expect(presence({ status: 'waiting', alive: false })).toBe('idle');
    expect(presence({ status: 'waiting' })).toBe('result');
  });
});
