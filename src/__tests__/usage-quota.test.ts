/** “Cursor 用量”弹窗里套餐额度面板的显示数据：文字、进度、警戒级别 */
import { QUOTA_DANGER_PERCENT, QUOTA_WARN_PERCENT, describeQuota, quotaLevel } from '../static/js/core/usage-quota.js';

const DEC_19 = Date.UTC(2026, 11, 19, 3, 0, 0); // 中国时间 12/19

describe('describeQuota', () => {
  test('按请求次数计费：已用 / 总额 / 剩余 / 重置日期', () => {
    const view = describeQuota({ unit: 'requests', used: 75, limit: 500, resetAt: DEC_19 });
    expect(view).toMatchObject({
      percent: 15,
      level: 'normal',
      used: '75',
      limit: '/ 500 次',
      remaining: '剩余 425 次',
      reset: '12/19 重置',
    });
    expect(view?.label).toBe('已用 75 次，共 500 次');
  });

  test('大数字带千分位', () => {
    const view = describeQuota({ unit: 'requests', used: 1234, limit: 10000, resetAt: null });
    expect(view).toMatchObject({ used: '1,234', limit: '/ 10,000 次', remaining: '剩余 8,766 次' });
  });

  test('没有请求次数上限的套餐：只显示百分比', () => {
    const view = describeQuota({ unit: 'percent', used: 42.5, limit: 100, resetAt: DEC_19 });
    expect(view).toMatchObject({ percent: 42.5, used: '42.5%', limit: '套餐用量', remaining: '剩余 57.5%', reset: '12/19 重置' });
  });

  test('没有重置时间：重置文字为空，不会显示 undefined', () => {
    expect(describeQuota({ unit: 'requests', used: 1, limit: 2, resetAt: null })?.reset).toBe('');
  });

  test('超额了：进度钳制在 100%，剩余不显示负数', () => {
    const view = describeQuota({ unit: 'requests', used: 620, limit: 500, resetAt: null });
    expect(view).toMatchObject({ percent: 100, level: 'danger', remaining: '剩余 0 次' });
    expect(describeQuota({ unit: 'percent', used: 130, limit: 100, resetAt: null })).toMatchObject({ percent: 100, remaining: '剩余 0%' });
  });

  test('用了 0 次：进度为 0', () => {
    expect(describeQuota({ unit: 'requests', used: 0, limit: 500, resetAt: null })).toMatchObject({ percent: 0, used: '0', remaining: '剩余 500 次' });
  });

  test('额度不可用（没数据 / 总额为 0 / 数值不是数字）：返回 null，由界面显示原因', () => {
    expect(describeQuota(null)).toBeNull();
    expect(describeQuota(undefined)).toBeNull();
    expect(describeQuota({ unit: 'requests', used: 5, limit: 0, resetAt: null })).toBeNull();
    expect(describeQuota({ unit: 'requests', used: Number.NaN, limit: 500, resetAt: null })).toBeNull();
  });
});

describe('quotaLevel：用掉多少比例起变色', () => {
  test('低于 80% 正常，80% 起黄色，95% 起红色', () => {
    expect(quotaLevel(0)).toBe('normal');
    expect(quotaLevel(QUOTA_WARN_PERCENT - 0.1)).toBe('normal');
    expect(quotaLevel(QUOTA_WARN_PERCENT)).toBe('warn');
    expect(quotaLevel(QUOTA_DANGER_PERCENT - 0.1)).toBe('warn');
    expect(quotaLevel(QUOTA_DANGER_PERCENT)).toBe('danger');
    expect(quotaLevel(100)).toBe('danger');
  });

  test('describeQuota 的级别和进度一致', () => {
    expect(describeQuota({ unit: 'requests', used: 400, limit: 500, resetAt: null })?.level).toBe('warn');
    expect(describeQuota({ unit: 'requests', used: 480, limit: 500, resetAt: null })?.level).toBe('danger');
  });
});
