import { autoEndNote, composerAccess, composerMode, composerPlaceholder, endButtonLabel } from '../static/js/core/thread-state.js';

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

describe('输入框能做什么：能输入 ≠ 能发送', () => {
  test('一切正常：能输入、能发送', () => {
    expect(composerAccess(waiting, true)).toEqual({ typing: true, sending: true, reason: null });
    expect(composerAccess({ status: 'working' }, true)).toEqual({ typing: true, sending: true, reason: null });
  });

  test('Cursor 那边没人在收（对话已结束 / AI 已停止）：照样能输入和删除，只是不能发送', () => {
    const expected = { typing: true, sending: false, reason: 'offline' };
    expect(composerAccess({ status: 'ended' }, true)).toEqual(expected);
    expect(composerAccess({ ...waiting, alive: false }, true)).toEqual(expected);
  });

  test('页面和服务断开：照样能输入和删除，只是不能发送（不会出现删不掉的内容）', () => {
    expect(composerAccess(waiting, false)).toEqual({ typing: true, sending: false, reason: 'disconnected' });
    expect(composerAccess({ status: 'working' }, false)).toEqual({ typing: true, sending: false, reason: 'disconnected' });
  });

  test('对话已结束又断线：原因是对话已停止（回 Cursor 发消息才是出路）', () => {
    expect(composerAccess({ status: 'ended' }, false).reason).toBe('offline');
  });

  test('没选对话：什么都不能做；没传连接状态按“已连接”处理', () => {
    expect(composerAccess(null, true)).toEqual({ typing: false, sending: false, reason: 'none' });
    expect(composerAccess(waiting)).toEqual({ typing: true, sending: true, reason: null });
  });

  test('断线时的 placeholder：说明重连后才能发送、可以先写', () => {
    const tip = '与服务的连接已中断，重连后才能发送；可以先写下内容';
    expect(composerPlaceholder(waiting, false)).toBe(tip);
    expect(composerPlaceholder({ status: 'working' }, false)).toBe(tip);
    // 对话已停止时，原因更重要：仍提示去 Cursor 发消息
    expect(composerPlaceholder({ status: 'ended' }, false)).toBe('网页端对话已结束，如要继续对话，请在Cursor此对话里发消息重新触发');
    expect(composerPlaceholder(null, false)).toBe('请先在左侧选择一个对话');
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
