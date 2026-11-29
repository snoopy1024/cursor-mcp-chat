/** 用量的浏览器本地缓存：额度和各范围的第一页明细，打开弹窗时先秒出缓存。 */
import { createUsageCache } from '../static/js/core/usage-cache.js';
import { rangeStart } from '../static/js/core/usage-ranges.js';

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}

const now = Date.parse('2026-11-29T05:00:00Z');
const quota = { unit: 'requests', used: 70, limit: 500, resetAt: Date.parse('2026-12-19T05:26:00Z') };
const event = (timestamp: number) => ({ timestamp, model: 'm', kind: '', tokens: 5, requests: 1 });
const page = (range: 'today' | 'week' | 'month', extra: Record<string, unknown> = {}) => ({
  range, start: rangeStart(range, now), end: now, total: 1, page: 1, hasMore: false, tokens: 123, events: [event(now - 1000)], ...extra
});

describe('用量缓存', () => {
  test('额度存下来，下次打开页面直接读出', () => {
    const storage = new MemoryStorage();
    expect(createUsageCache(storage).loadQuota()).toBeNull();
    createUsageCache(storage).saveQuota(quota);
    expect(createUsageCache(storage).loadQuota()).toEqual(quota);
    createUsageCache(storage).saveQuota(null);
    expect(createUsageCache(storage).loadQuota()).toBeNull();
  });

  test('缓存里的额度格式不对就当作没有', () => {
    const storage = new MemoryStorage();
    storage.setItem('cf_cu_quota_v1', JSON.stringify({ quota: { unit: 'requests', used: 'x', limit: 5 } }));
    expect(createUsageCache(storage).loadQuota()).toBeNull();
    storage.setItem('cf_cu_quota_v1', '{broken');
    expect(createUsageCache(storage).loadQuota()).toBeNull();
  });

  test('每个范围各存一份第一页明细', () => {
    const cache = createUsageCache(new MemoryStorage());
    cache.saveEvents(page('today'));
    cache.saveEvents(page('week', { tokens: 456 }));
    expect(cache.loadEvents('today', now)).toMatchObject({ range: 'today', tokens: 123 });
    expect(cache.loadEvents('week', now)).toMatchObject({ range: 'week', tokens: 456 });
    expect(cache.loadEvents('month', now)).toBeNull();
  });

  test('只缓存第一页；Token 总数没拿到时存为空', () => {
    const cache = createUsageCache(new MemoryStorage());
    cache.saveEvents(page('week', { page: 2 }));
    expect(cache.loadEvents('week', now)).toBeNull();
    cache.saveEvents(page('week', { tokens: undefined }));
    expect(cache.loadEvents('week', now)).toMatchObject({ tokens: null });
  });

  test('旧版后台服务返回的数据没有 range，不缓存（否则会把本周的数据当成“今天”存起来）', () => {
    const cache = createUsageCache(new MemoryStorage());
    const { range: _range, ...legacy } = page('today');
    cache.saveEvents(legacy as never);
    for (const range of ['today', 'week', 'month'] as const) expect(cache.loadEvents(range, now)).toBeNull();
  });

  test('过了那个周期的缓存不再使用（昨天的“今天”、上周的“本周”）', () => {
    const wednesday = Date.parse('2026-11-25T04:00:00Z');
    const cache = createUsageCache(new MemoryStorage());
    for (const range of ['today', 'week', 'month'] as const) {
      cache.saveEvents(page(range, { start: rangeStart(range, wednesday), end: wednesday }));
    }
    const thursday = wednesday + 24 * 3_600_000;
    expect(cache.loadEvents('today', thursday)).toBeNull();
    expect(cache.loadEvents('week', thursday)).not.toBeNull(); // 同一周内仍然有效
    expect(cache.loadEvents('month', thursday)).not.toBeNull();
    const nextMonday = Date.parse('2026-11-29T16:00:00Z'); // 中国时间下周一 00:00
    expect(cache.loadEvents('week', nextMonday)).toBeNull();
    expect(cache.loadEvents('month', nextMonday)).not.toBeNull();
    expect(cache.loadEvents('month', Date.parse('2026-11-30T16:00:00Z'))).toBeNull(); // 12/01 00:00（中国）
  });

  test('换账号 / 移除 Token 时清掉额度和所有明细，但保留选过的范围', () => {
    const cache = createUsageCache(new MemoryStorage());
    cache.saveQuota(quota);
    cache.saveEvents(page('today'));
    cache.saveEvents(page('month'));
    cache.saveRange('month');
    cache.clear();
    expect(cache.loadQuota()).toBeNull();
    expect(cache.loadEvents('today', now)).toBeNull();
    expect(cache.loadEvents('month', now)).toBeNull();
    expect(cache.loadRange()).toBe('month');
  });

  test('记住上次选的范围，默认本周', () => {
    const storage = new MemoryStorage();
    expect(createUsageCache(storage).loadRange()).toBe('week');
    createUsageCache(storage).saveRange('today');
    expect(createUsageCache(storage).loadRange()).toBe('today');
    storage.setItem('cf_cu_range', JSON.stringify({ range: 'bogus' }));
    expect(createUsageCache(storage).loadRange()).toBe('week');
  });

  test('浏览器不让存（存储已满 / 被禁用）时照常工作，只是没有缓存', () => {
    const broken = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('quota'); },
      removeItem() { throw new Error('denied'); }
    };
    const cache = createUsageCache(broken as unknown as Storage);
    expect(() => cache.saveQuota(quota)).not.toThrow();
    expect(() => cache.saveEvents(page('week'))).not.toThrow();
    expect(() => cache.clear()).not.toThrow();
    expect(cache.loadQuota()).toBeNull();
    expect(cache.loadEvents('week', now)).toBeNull();
    expect(createUsageCache(null).loadRange()).toBe('week');
  });
});
