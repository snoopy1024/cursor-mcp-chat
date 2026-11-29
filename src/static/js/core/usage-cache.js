// Cursor 额度 / 用量明细的浏览器本地缓存：打开页面和弹窗时先用缓存秒出，再等服务端的新数据来更新。
// 只存已经展示过的结果，不含 Token；换账号 / 移除 Token 时整体清掉。

import { DEFAULT_RANGE, USAGE_RANGES, isUsageRange, rangeStart } from './usage-ranges.js';

const QUOTA_KEY = 'cf_cu_quota_v1';
const RANGE_KEY = 'cf_cu_range';
const eventsKey = (range) => `cf_cu_events_${range}_v1`;

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // 隐私模式 / 被禁用：当作没有缓存
  }
}

export function createUsageCache(storage = browserStorage()) {
  const read = (key) => {
    try {
      const value = JSON.parse(storage?.getItem(key) ?? 'null');
      return isObject(value) ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const write = (key, value) => {
    try {
      storage?.setItem(key, JSON.stringify(value));
    } catch { /* 存储已满 / 被禁用：没有缓存也能用 */ }
  };
  const remove = (key) => {
    try {
      storage?.removeItem(key);
    } catch { /* 同上 */ }
  };

  return {
    loadQuota() {
      const { quota } = read(QUOTA_KEY) ?? {};
      return isObject(quota) && (quota.unit === 'requests' || quota.unit === 'percent') &&
        isNumber(quota.used) && isNumber(quota.limit) ? quota : null;
    },
    saveQuota(quota) {
      if (quota) write(QUOTA_KEY, { quota });
      else remove(QUOTA_KEY);
    },

    /** 某个范围的第一页明细；已经过了那个“今天 / 本周 / 本月”就不再用（显示出来会是上一个周期的数据） */
    loadEvents(range, now = Date.now()) {
      const page = read(eventsKey(range));
      if (!page || page.range !== range || page.start !== rangeStart(range, now) ||
          !isNumber(page.end) || !isNumber(page.total) || !Array.isArray(page.events)) return null;
      return page;
    },
    saveEvents(page) {
      if (page.page !== 1 || !isUsageRange(page.range)) return; // 没带 range：说明后台服务还是旧版本
      write(eventsKey(page.range), {
        range: page.range, start: page.start, end: page.end, total: page.total, page: 1,
        hasMore: page.hasMore, tokens: isNumber(page.tokens) ? page.tokens : null, events: page.events,
      });
    },

    loadRange() {
      const { range } = read(RANGE_KEY) ?? {};
      return isUsageRange(range) ? range : DEFAULT_RANGE;
    },
    saveRange(range) {
      write(RANGE_KEY, { range });
    },

    /** 换账号 / 移除 Token / 登录失效：旧账号的数据不能再显示 */
    clear() {
      remove(QUOTA_KEY);
      for (const { id } of USAGE_RANGES) remove(eventsKey(id));
    },
  };
}
