/**
 * 用量弹窗的时间范围：今天 / 本周 / 本月都按中国时间（UTC+8）算，
 * 服务端（usage-range.ts）和页面（usage-ranges.js）各有一份实现，这里保证两边结果一致。
 */
import { rangeStart, parseUsageRange, USAGE_RANGES } from '../server/usage-range.js';
import {
  rangeStart as pageRangeStart, formatDay, formatTime, formatTokens, formatCount, formatPeriod, USAGE_RANGES as PAGE_RANGES,
  isUsageRange, DEFAULT_RANGE
} from '../static/js/core/usage-ranges.js';

const at = (iso: string) => Date.parse(iso);

describe('今天 / 本周 / 本月的起点（中国时间 00:00）', () => {
  test('周日晚上（UTC）在中国已经是周一，本周从这个周一开始', () => {
    const now = at('2026-11-29T17:00:00Z'); // 中国时间 周一 11/30 01:00
    expect(rangeStart('week', now)).toBe(at('2026-11-29T16:00:00Z'));
    expect(rangeStart('today', now)).toBe(at('2026-11-29T16:00:00Z'));
  });

  test('周日白天仍属于上一个周一开始的这一周', () => {
    const now = at('2026-11-29T05:00:00Z'); // 中国时间 周日 11/29 13:00
    expect(rangeStart('week', now)).toBe(at('2026-11-22T16:00:00Z')); // 11/23 周一 00:00（中国）
    expect(rangeStart('today', now)).toBe(at('2026-11-28T16:00:00Z'));
  });

  test('月初：UTC 还在上个月的最后一天，中国时间已经是新的一个月', () => {
    const now = at('2026-11-30T16:30:00Z'); // 中国时间 12/01 00:30
    expect(rangeStart('month', now)).toBe(at('2026-11-30T16:00:00Z'));
    expect(rangeStart('week', now)).toBe(at('2026-11-29T16:00:00Z'));
  });

  test('刚好 00:00 属于新的一天，差 1 毫秒还是前一天', () => {
    const midnight = at('2026-11-29T16:00:00Z');
    expect(rangeStart('today', midnight)).toBe(midnight);
    expect(rangeStart('today', midnight - 1)).toBe(at('2026-11-28T16:00:00Z'));
  });

  test('跨年：周一在上一年', () => {
    const now = at('2027-01-01T04:00:00Z'); // 中国时间 周五 2027-01-01 12:00
    expect(rangeStart('week', now)).toBe(at('2026-12-27T16:00:00Z')); // 2026-12-28 周一
    expect(rangeStart('month', now)).toBe(at('2026-12-31T16:00:00Z'));
  });

  test('页面和服务端的算法一致', () => {
    for (let now = at('2026-01-01T00:00:00Z'); now < at('2027-03-05T00:00:00Z'); now += 5 * 3_600_000 + 17 * 60_000) {
      for (const range of USAGE_RANGES) expect(pageRangeStart(range, now)).toBe(rangeStart(range, now));
    }
    expect(PAGE_RANGES.map(({ id }) => id)).toEqual([...USAGE_RANGES]);
  });

  test('只认识 today / week / month', () => {
    expect(parseUsageRange('month')).toBe('month');
    expect(parseUsageRange('year')).toBeUndefined();
    expect(parseUsageRange(undefined)).toBeUndefined();
    expect(isUsageRange('today')).toBe(true);
    expect(isUsageRange('all')).toBe(false);
    expect(DEFAULT_RANGE).toBe('week');
  });
});

describe('用量弹窗的显示格式', () => {
  test('时间按中国时间显示，不受浏览器所在时区影响', () => {
    expect(formatTime(at('2026-11-29T13:30:00Z'))).toBe('11/29 21:30');
    expect(formatTime(at('2026-11-29T16:05:00Z'))).toBe('11/30 00:05');
    expect(formatDay(at('2026-12-19T05:26:00Z'))).toBe('12/19');
  });

  test('起止日期同一天只写一次', () => {
    expect(formatPeriod(at('2026-11-28T16:00:00Z'), at('2026-11-29T05:00:00Z'))).toBe('11/29');
    expect(formatPeriod(at('2026-11-22T16:00:00Z'), at('2026-11-29T05:00:00Z'))).toBe('11/23 – 11/29');
  });

  test('Token 数量按中文习惯用万 / 亿，不到一万直接写数字', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1_234)).toBe('1,234');
    expect(formatTokens(10_000)).toBe('1万');
    expect(formatTokens(12_345)).toBe('1.23万');
    expect(formatTokens(229_500)).toBe('22.9万');
    expect(formatTokens(2_216_527)).toBe('222万');
    expect(formatTokens(22_165_268)).toBe('2217万');
    expect(formatTokens(463_300_000)).toBe('4.63亿');
    expect(formatTokens(1_234_000_000)).toBe('12.3亿');
    expect(formatTokens(12_340_000_000)).toBe('123亿');
  });

  test('四舍五入进位后换单位，不会出现“10000万”', () => {
    expect(formatTokens(99_996_000)).toBe('1亿');
    expect(formatTokens(99_999_999)).toBe('1亿');
    expect(formatTokens(100_000_000)).toBe('1亿');
  });

  test('完整数字带千分位', () => {
    expect(formatCount(618_361_000)).toBe('618,361,000');
  });
});
