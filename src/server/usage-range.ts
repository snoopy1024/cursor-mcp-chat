/**
 * 用量明细的时间范围：今天 / 本周 / 本月，一律按中国时间（UTC+8，没有夏令时）算。
 * 周从周一 00:00 开始。前端有一份同样的实现（static/js/core/usage-ranges.js），两边由单测保证结果一致。
 */

export type UsageRange = 'today' | 'week' | 'month';

export const USAGE_RANGES: readonly UsageRange[] = ['today', 'week', 'month'];

/** 中国时间比 UTC 快 8 小时 */
export const CHINA_OFFSET_MS = 8 * 3_600_000;

export function parseUsageRange(value: unknown): UsageRange | undefined {
  return USAGE_RANGES.find(range => range === value);
}

/** now 所在的“今天 / 本周 / 本月”从什么时候开始（毫秒时间戳，中国时间 00:00） */
export function rangeStart(range: UsageRange, now: number): number {
  const local = new Date(now + CHINA_OFFSET_MS); // 把中国时间的“墙上时钟”当 UTC 读
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();
  const startLocal =
    range === 'month' ? Date.UTC(year, month, 1) :
    range === 'week' ? Date.UTC(year, month, day - (local.getUTCDay() + 6) % 7) :
    Date.UTC(year, month, day);
  return startLocal - CHINA_OFFSET_MS;
}
