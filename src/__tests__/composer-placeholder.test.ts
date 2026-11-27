import { autoEndNote, composerMode, composerPlaceholder, endButtonLabel } from '../static/js/core/thread-state.js';

const now = 1_000_000;
const waiting = { status: 'waiting', alive: true, waitingSessionId: 's1' };

describe('输入框 placeholder', () => {
  test('AI 在等你：继续回复Cursor（倒计时不在这里）', () => {
    expect(composerPlaceholder({ ...waiting, deadlineAt: now + 57 * 60_000 })).toBe('继续回复Cursor');
    expect(composerPlaceholder(waiting)).toBe('继续回复Cursor');
  });

  test('AI 工作中：可先写下需求排队，执行完后自动发送', () => {
    expect(composerPlaceholder({ status: 'working', deadlineAt: now + 60_000 })).toBe('Cursor 执行中，可先写下需求排队，执行完后自动发送');
  });

  test('AI 已停止 / 已结束：提示去 Cursor 发消息重新触发', () => {
    const tip = '网页端对话已结束，如要继续对话，请在Cursor此对话里发消息重新触发';
    expect(composerPlaceholder({ ...waiting, alive: false })).toBe(tip);
    expect(composerPlaceholder({ status: 'ended' })).toBe(tip);
  });

  test('没选对话', () => {
    expect(composerPlaceholder(null)).toBe('请先在左侧选择一个对话');
  });

  test('输入框模式', () => {
    expect(composerMode(null)).toBe('none');
    expect(composerMode(waiting)).toBe('reply');
    expect(composerMode({ status: 'waiting' })).toBe('queue'); // 还没有存活的等待会话
    expect(composerMode({ status: 'working' })).toBe('queue');
    expect(composerMode({ status: 'ended' })).toBe('offline');
  });
});

describe('右上角「结束对话」按钮文案', () => {
  test('AI 在等你：倒计时和文案是同一个按钮，如「57:40 结束对话」', () => {
    expect(endButtonLabel({ ...waiting, deadlineAt: now + 57 * 60_000 + 40_000 }, now)).toBe('57:40 结束对话');
  });

  test('还没有 deadlineAt：只显示「结束对话」', () => {
    expect(endButtonLabel(waiting, now)).toBe('结束对话');
  });

  test('到点了显示 00:00，不出现负数', () => {
    expect(endButtonLabel({ ...waiting, deadlineAt: now - 5000 }, now)).toBe('00:00 结束对话');
  });

  test('回复发出后（AI 工作中，倒计时取消）/ AI 已停止 / 已结束 / 没选对话：没有这个按钮', () => {
    expect(endButtonLabel({ status: 'working', deadlineAt: now + 60_000 }, now)).toBe('');
    expect(endButtonLabel({ ...waiting, alive: false, deadlineAt: now + 60_000 }, now)).toBe('');
    expect(endButtonLabel({ status: 'ended' }, now)).toBe('');
    expect(endButtonLabel(null, now)).toBe('');
  });
});

describe('结束对话弹窗里的自动结束提示', () => {
  test('AI 在等你：带上剩余时间', () => {
    expect(autoEndNote({ ...waiting, deadlineAt: now + 47 * 60_000 + 29_000 }, now)).toBe('若始终没有输入，网页端也会在 47:29 后自动结束对话。');
  });

  test('到点了：不出现 00:00', () => {
    expect(autoEndNote({ ...waiting, deadlineAt: now - 1000 }, now)).toBe('网页端即将自动结束对话。');
  });

  test('没有倒计时 / AI 不在等你：不显示', () => {
    expect(autoEndNote(waiting, now)).toBe('');
    expect(autoEndNote({ status: 'working', deadlineAt: now + 60_000 }, now)).toBe('');
    expect(autoEndNote(null, now)).toBe('');
  });
});
