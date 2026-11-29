/**
 * 用量明细的时间范围：今天 / 本周 / 本月，一律按中国时间（UTC+8，没有夏令时）算。
 * 周从周一 00:00 开始。前端有一份同样的实现（static/js/core/usage-ranges.js），两边由单测保证结果一致。
 */
export type UsageRange = 'today' | 'week' | 'month';
export declare const USAGE_RANGES: readonly UsageRange[];
/** 中国时间比 UTC 快 8 小时 */
export declare const CHINA_OFFSET_MS: number;
export declare function parseUsageRange(value: unknown): UsageRange | undefined;
/** now 所在的“今天 / 本周 / 本月”从什么时候开始（毫秒时间戳，中国时间 00:00） */
export declare function rangeStart(range: UsageRange, now: number): number;
