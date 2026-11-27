/**
 * 聊天页前端的纯逻辑：一轮执行的用时计算（turn.js）、发送中队列（outbox.js）、用时格式化
 */
import { reportElapsed, runStart } from '../static/js/core/turn.js';
import { outbox } from '../static/js/core/outbox.js';
import { fmtElapsed } from '../static/js/core/utils.js';

const ai = (ts: number, extra: object = {}) => ({ id: `a${ts}`, role: 'ai', kind: 'report', text: 'r', ts, ...extra });
const user = (ts: number, extra: object = {}) => ({ id: `u${ts}`, role: 'user', kind: 'reply', text: 'ok', ts, ...extra });
const system = (ts: number) => ({ id: `s${ts}`, role: 'system', kind: 'notice', text: 'n', ts });

describe('reportElapsed：AI 汇报这一轮用了多久', () => {
  test('从用户回复到 AI 再次汇报', () => {
    const list = [ai(1000), user(5000), ai(52000)];
    expect(reportElapsed(list, 2)).toBe(47000);
  });

  test('第一条汇报前没有用户消息：返回 0', () => {
    expect(reportElapsed([ai(1000)], 0)).toBe(0);
  });

  test('这一轮中途又排队了指令：从最早的那条用户消息算起', () => {
    const list = [ai(0), user(1000), user(30000, { kind: 'queued' }), ai(61000)];
    expect(reportElapsed(list, 3)).toBe(60000);
  });

  test('已撤回的指令不算；系统提示不算', () => {
    const list = [ai(0), user(1000, { kind: 'queued', withdrawn: true }), system(2000), user(10000), ai(40000)];
    expect(reportElapsed(list, 4)).toBe(30000);
  });

  test('只算上一次汇报之后的消息', () => {
    const list = [ai(0), user(1000), ai(2000), user(100000), ai(130000)];
    expect(reportElapsed(list, 2)).toBe(1000);
    expect(reportElapsed(list, 4)).toBe(30000);
  });

  test('不是 AI 汇报的消息返回 0', () => {
    const list = [ai(0), user(1000)];
    expect(reportElapsed(list, 1)).toBe(0);
    expect(reportElapsed(list, 9)).toBe(0);
  });
});

describe('runStart：AI 正在执行的这一轮从哪一刻开始', () => {
  test('最后一次汇报之后用户发的第一条消息', () => {
    const list = [ai(0), user(1000), user(30000, { kind: 'queued' })];
    expect(runStart(list, { statusSince: 99999 })).toBe(1000);
  });

  test('用户消息之后排队指令被取走重置了 statusSince，也不影响计时起点', () => {
    const list = [ai(0), user(1000)];
    expect(runStart(list, { statusSince: 50000 })).toBe(1000);
  });

  test('之后没有用户消息：退回线程进入工作中的时刻', () => {
    expect(runStart([ai(0), system(500)], { statusSince: 777 })).toBe(777);
    expect(runStart([], { statusSince: 777 })).toBe(777);
  });
});

describe('fmtElapsed', () => {
  test.each([
    [0, '0 秒'],
    [47_000, '47 秒'],
    [59_999, '59 秒'],
    [65_000, '1 分 05 秒'],
    [3_599_000, '59 分 59 秒'],
    [3_723_000, '1 小时 02 分'],
    [-5, '0 秒'],
  ])('%d ms -> %s', (ms, text) => {
    expect(fmtElapsed(ms)).toBe(text);
  });
});

describe('outbox：发送中的消息', () => {
  const clear = (threadId: string) => outbox.list(threadId).forEach((it: { id: string }) => outbox.remove(it.id));
  afterEach(() => {
    clear('t1');
    clear('t2');
  });

  test('add 之后是发送中，按对话分开', () => {
    outbox.add('t1', { text: '你好', images: [] });
    outbox.add('t2', { text: '另一个', images: [] });
    expect(outbox.list('t1').map((i: { status: string }) => i.status)).toEqual(['sending']);
    expect(outbox.list('t2')).toHaveLength(1);
  });

  test('失败标红留原地，重试后回到发送中并清掉错误', () => {
    const item = outbox.add('t1', { text: '你好', images: [] });
    outbox.fail(item.id, '服务器没有响应');
    expect(outbox.list('t1')[0]).toMatchObject({ status: 'failed', error: '服务器没有响应' });
    outbox.sending(item.id);
    expect(outbox.list('t1')[0]).toMatchObject({ status: 'sending', error: '' });
  });

  test('服务端推回同文字的用户消息：气泡撤掉', () => {
    outbox.add('t1', { text: '  你好 ', images: [] });
    outbox.settle('t1', { role: 'user', kind: 'reply', text: '你好', ts: Date.now() });
    expect(outbox.list('t1')).toHaveLength(0);
  });

  test('图片数量要对得上；AI 消息、别的对话的消息不会撤掉气泡', () => {
    outbox.add('t1', { text: '看图', images: [{ name: 'a.png', url: 'data:x' }] });
    outbox.settle('t1', { role: 'user', kind: 'reply', text: '看图', ts: 1 }); // 没带图
    outbox.settle('t2', { role: 'user', kind: 'reply', text: '看图', images: [{}], ts: 1 }); // 别的对话
    outbox.settle('t1', { role: 'ai', kind: 'report', text: '看图', images: [{}], ts: 1 });
    expect(outbox.list('t1')).toHaveLength(1);
    outbox.settle('t1', { role: 'user', kind: 'queued', text: '看图', images: [{}], ts: 1 });
    expect(outbox.list('t1')).toHaveLength(0);
  });

  test('两条同文字的消息：一条一条对应撤掉，优先撤发送中的', () => {
    const first = outbox.add('t1', { text: '继续', images: [] });
    outbox.fail(first.id, '超时');
    outbox.add('t1', { text: '继续', images: [] });
    outbox.settle('t1', { role: 'user', kind: 'reply', text: '继续', ts: 1 });
    expect(outbox.list('t1').map((i: { status: string }) => i.status)).toEqual(['failed']);
    outbox.settle('t1', { role: 'user', kind: 'reply', text: '继续', ts: 2 });
    expect(outbox.list('t1')).toHaveLength(0);
  });

  test('重连后补拉的消息里已经有了：失败的气泡也撤掉；之前就有的旧消息不算', () => {
    const item = outbox.add('t1', { text: '部署一下', images: [] });
    outbox.fail(item.id, '连接中断');
    const old = { role: 'user', kind: 'reply', text: '部署一下', ts: item.sentAt - 60_000 };
    outbox.reconcile('t1', [old]);
    expect(outbox.list('t1')).toHaveLength(1);
    outbox.reconcile('t1', [old, { role: 'user', kind: 'reply', text: '部署一下', ts: item.sentAt + 500 }]);
    expect(outbox.list('t1')).toHaveLength(0);
  });

  test('onChange：增删改都会通知', () => {
    let calls = 0;
    outbox.onChange(() => calls++);
    const item = outbox.add('t1', { text: 'x', images: [] });
    outbox.fail(item.id, 'e');
    outbox.remove(item.id);
    expect(calls).toBe(3);
  });
});
