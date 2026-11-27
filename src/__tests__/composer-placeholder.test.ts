import { composerMode, composerPlaceholder } from '../static/js/core/thread-state.js';

describe('输入框 placeholder：等你回复和倒计时合并成一句', () => {
  const now = 1_000_000;
  const waiting = { status: 'waiting', alive: true, waitingSessionId: 's1' };

  test('等你回复：带上剩余时间（来自服务端下发的 deadlineAt）', () => {
    expect(composerPlaceholder({ ...waiting, deadlineAt: now + 57 * 60_000 + 40_000 }, now)).toBe('继续回复 AI，57:40 后会自动结束对话');
  });

  test('等你回复但还没有 deadlineAt：只提示继续回复', () => {
    expect(composerPlaceholder(waiting, now)).toBe('继续回复 AI…');
  });

  test('到点了不出现 00:00 / 负数', () => {
    expect(composerPlaceholder({ ...waiting, deadlineAt: now - 5000 }, now)).toBe('继续回复 AI，即将自动结束对话');
  });

  test('AI 工作中（回复已发出，倒计时已取消）：不带倒计时', () => {
    expect(composerPlaceholder({ status: 'working', deadlineAt: now + 60_000 }, now)).toBe('AI 正在工作，可先写下要补充的内容…');
  });

  test('AI 已停止 / 已结束：提示回 Cursor，不带倒计时', () => {
    expect(composerPlaceholder({ ...waiting, alive: false, deadlineAt: now + 60_000 }, now)).toBe('请回 Cursor 发消息');
    expect(composerPlaceholder({ status: 'ended' }, now)).toBe('请回 Cursor 发消息');
  });

  test('没选对话', () => {
    expect(composerPlaceholder(null, now)).toBe('请先在左侧选择一个对话');
  });

  test('输入框模式', () => {
    expect(composerMode(null)).toBe('none');
    expect(composerMode(waiting)).toBe('reply');
    expect(composerMode({ status: 'waiting' })).toBe('queue'); // 还没有存活的等待会话
    expect(composerMode({ status: 'working' })).toBe('queue');
    expect(composerMode({ status: 'ended' })).toBe('offline');
  });
});
