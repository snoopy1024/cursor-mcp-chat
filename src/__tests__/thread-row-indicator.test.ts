import { rowIndicator } from '../static/js/core/thread-state.js';

describe('对话列表右侧指示：只有转圈和绿点，没有红点', () => {
  test('有新汇报、还没点进去看：绿点（倒计时另外显示）', () => {
    expect(rowIndicator('result', true)).toBe('new');
  });

  test('点进去看过之后：绿点消失，只剩倒计时', () => {
    expect(rowIndicator('result', false)).toBeNull();
  });

  test('AI 运行中：转圈，未读与否都一样', () => {
    expect(rowIndicator('running', false)).toBe('running');
    expect(rowIndicator('running', true)).toBe('running');
  });

  test('已结束 / 不再运行：什么都不显示（没有红点）', () => {
    expect(rowIndicator('idle', true)).toBeNull();
    expect(rowIndicator('idle', false)).toBeNull();
  });
});
