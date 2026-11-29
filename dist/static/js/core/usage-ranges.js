// Cursor 用量弹窗里的时间范围和数字、时间的显示格式。时间一律按中国时间（UTC+8）。
// 范围的起点算法与服务端 server/usage-range.ts 完全一致（有单测对照）。

export const USAGE_RANGES = [
  { id: 'today', label: '今天' },
  { id: 'week', label: '本周' },
  { id: 'month', label: '本月' },
];

export const DEFAULT_RANGE = 'week';
export const isUsageRange = (value) => USAGE_RANGES.some(({ id }) => id === value);

const CHINA_OFFSET_MS = 8 * 3_600_000;

/** now 所在的今天 / 本周（周一）/ 本月，从什么时候开始（毫秒时间戳，中国时间 00:00） */
export function rangeStart(range, now) {
  const local = new Date(now + CHINA_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const day = local.getUTCDate();
  const startLocal =
    range === 'month' ? Date.UTC(year, month, 1) :
    range === 'week' ? Date.UTC(year, month, day - (local.getUTCDay() + 6) % 7) :
    Date.UTC(year, month, day);
  return startLocal - CHINA_OFFSET_MS;
}

const china = (options) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ...options });
const dayFormat = china({ month: 'numeric', day: 'numeric' });
const timeFormat = china({ month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const countFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

/** 11/29 */
export const formatDay = (timestamp) => dayFormat.format(timestamp);
/** 11/29 21:30 */
export const formatTime = (timestamp) => timeFormat.format(timestamp);
/** 1,234 */
export const formatCount = (count) => countFormat.format(count);

/** 保留三位有效数字、去掉多余的 0：4.63 / 46.3 / 463 */
function significant(value) {
  return String(Number(value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0)));
}

/** Token 数量按中文习惯用万 / 亿：4.63亿、2217万、22.9万，不到一万的直接写数字 */
export function formatTokens(count) {
  if (count < 10_000) return formatCount(count);
  const tenThousands = count / 10_000;
  return Math.round(tenThousands) < 10_000 ? `${significant(tenThousands)}万` : `${significant(count / 100_000_000)}亿`;
}

/** 起止日期：同一天只写一次（今天 → 11/29；本周 → 11/23 – 11/29） */
export function formatPeriod(start, end) {
  const from = formatDay(start);
  const to = formatDay(end);
  return from === to ? from : `${from} – ${to}`;
}
