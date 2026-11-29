// 套餐额度的显示数据：把服务端的 quota（已用 / 总额 / 重置时间）整理成界面要显示的文字、进度和警戒级别。
// 纯函数，不碰 DOM，便于单测；“用量”弹窗里的额度面板（widgets/usage-quota.js）用它。

import { formatCount, formatDay } from './usage-ranges.js';

/** 用掉多少比例起变色：黄色提醒 / 红色告急 */
export const QUOTA_WARN_PERCENT = 80;
export const QUOTA_DANGER_PERCENT = 95;

export function quotaLevel(percent) {
  return percent >= QUOTA_DANGER_PERCENT ? 'danger' : percent >= QUOTA_WARN_PERCENT ? 'warn' : 'normal';
}

/**
 * @param {{ unit: 'requests' | 'percent', used: number, limit: number, resetAt: number | null } | null | undefined} quota
 * @returns {null | { percent: number, level: 'normal' | 'warn' | 'danger', used: string, limit: string, remaining: string, reset: string, label: string }}
 *   percent 是 0–100 的进度（已钳制）；其余是现成的显示文字；quota 不可用时返回 null
 */
export function describeQuota(quota) {
  if (!quota || !(quota.limit > 0) || !Number.isFinite(quota.used)) return null;
  const percent = Math.min(100, Math.max(0, (quota.used / quota.limit) * 100));
  const reset = quota.resetAt ? `${formatDay(quota.resetAt)} 重置` : '';
  const base = { percent, level: quotaLevel(percent), reset };

  if (quota.unit === 'requests') {
    const remaining = Math.max(0, quota.limit - quota.used);
    return {
      ...base,
      used: formatCount(quota.used),
      limit: `/ ${formatCount(quota.limit)} 次`,
      remaining: `剩余 ${formatCount(remaining)} 次`,
      label: `已用 ${formatCount(quota.used)} 次，共 ${formatCount(quota.limit)} 次`,
    };
  }

  // 没有请求次数上限的套餐：Cursor 只给用量百分比
  const remaining = Math.max(0, 100 - quota.used);
  return {
    ...base,
    used: `${formatCount(quota.used)}%`,
    limit: '套餐用量',
    remaining: `剩余 ${formatCount(remaining)}%`,
    label: `套餐已用 ${formatCount(quota.used)}%`,
  };
}
