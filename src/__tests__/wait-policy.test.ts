import { buildWaitingText, formatElapsed, resolveWaitSeconds } from '../utils/wait-policy.js';

describe('resolveWaitSeconds：AI 传的等待时长只是建议，太短会被抬到下限', () => {
  const limits = { min: 1200, max: 1200 };

  test('没传 / 乱传 → 用上限', () => {
    expect(resolveWaitSeconds(undefined, limits)).toBe(1200);
    expect(resolveWaitSeconds('abc', limits)).toBe(1200);
    expect(resolveWaitSeconds(NaN, limits)).toBe(1200);
  });

  test('AI 传 45 秒（旧规则的习惯）也会被抬到下限', () => {
    expect(resolveWaitSeconds(45, limits)).toBe(1200);
  });

  test('超过上限会被压到上限', () => {
    expect(resolveWaitSeconds(99999, { min: 60, max: 600 })).toBe(600);
  });

  test('下限小于上限时，介于两者之间的值原样保留', () => {
    expect(resolveWaitSeconds(300, { min: 60, max: 600 })).toBe(300);
    expect(resolveWaitSeconds(10, { min: 60, max: 600 })).toBe(60);
  });

  test('下限被误配得比上限还大时，按上限处理且不会小于 1', () => {
    expect(resolveWaitSeconds(5, { min: 5000, max: 100 })).toBe(100);
    expect(resolveWaitSeconds(0, { min: 0, max: 0 })).toBe(1);
  });
});

describe('buildWaitingText', () => {
  const base = { sessionId: 'sess-1', remainingSeconds: 3000, waitCount: 1, elapsedMs: 0 };

  test('保留旧的机器可读字段，并明确要求继续等待', () => {
    const text = buildWaitingText(base);
    expect(text).toContain('sess-1');
    expect(text).toContain('status: waiting');
    expect(text).toContain('remaining_seconds: 3000');
    expect(text).toContain('wait_feedback');
    expect(text).toContain('不要结束本轮');
  });

  test('每次的次数和累计时长都不同，避免被当成重复输出的死循环', () => {
    const a = buildWaitingText({ ...base, waitCount: 2, elapsedMs: 20 * 60_000 });
    const b = buildWaitingText({ ...base, waitCount: 3, elapsedMs: 40 * 60_000 });
    expect(a).toContain('第 2 次');
    expect(a).toContain('20 分');
    expect(b).toContain('第 3 次');
    expect(b).toContain('40 分');
    expect(a).not.toBe(b);
  });

  test('只在明确写着「用户长时间未响应，任务结束」时才允许结束', () => {
    expect(buildWaitingText(base)).toContain('用户长时间未响应，任务结束');
  });
});

describe('formatElapsed', () => {
  test('不足一分钟只写秒', () => {
    expect(formatElapsed(45_000)).toBe('45 秒');
  });
  test('超过一分钟写分秒', () => {
    expect(formatElapsed(125_000)).toBe('2 分 5 秒');
  });
  test('负数当 0', () => {
    expect(formatElapsed(-5)).toBe('0 秒');
  });
});
