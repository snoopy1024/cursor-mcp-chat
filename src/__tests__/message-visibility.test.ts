import { isHiddenMessage } from '../static/js/core/message-visibility.js';

describe('聊天里不显示的消息', () => {
  test('撤回的指令直接不显示（不管有没有被取走）', () => {
    expect(isHiddenMessage({ role: 'user', kind: 'queued', text: '撤回我', withdrawn: true })).toBe(true);
  });

  test('老版本留下的“AI 已取走 N 条排队指令”系统提示不显示', () => {
    expect(isHiddenMessage({ role: 'system', kind: 'notice', text: 'AI 已取走 1 条排队指令' })).toBe(true);
    expect(isHiddenMessage({ role: 'system', kind: 'notice', text: ' AI 已取走 12 条排队指令 ' })).toBe(true);
  });

  test('别的系统提示、普通消息、排队中的指令照常显示', () => {
    expect(isHiddenMessage({ role: 'system', kind: 'notice', text: '已长时间无人响应（约 60 分钟），已通知 AI 结束本次对话。' })).toBe(false);
    expect(isHiddenMessage({ role: 'system', kind: 'standby', text: '你暂未回复，AI 已自动待机（第 1 次，累计约 20 分钟）' })).toBe(false);
    expect(isHiddenMessage({ role: 'user', kind: 'queued', text: '排队中', delivered: false })).toBe(false);
    expect(isHiddenMessage({ role: 'user', kind: 'reply', text: '普通回复' })).toBe(false);
    expect(isHiddenMessage({ role: 'ai', kind: 'report', text: 'AI 已取走 1 条排队指令' })).toBe(false); // 只认系统提示，AI 自己写的不动
  });
});
