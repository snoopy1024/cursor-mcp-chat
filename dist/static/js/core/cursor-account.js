import { api } from './api.js';
import { createStore } from './store.js';
import { createUsageCache } from './usage-cache.js';
import { USAGE_RANGES } from './usage-ranges.js';

const POLL_MS = 60_000;
/** 切回页面时，距上次刷新超过这么久才再请求一次 */
const RESUME_REFRESH_MS = 30_000;
/** 某个范围预取失败后，至少隔这么久再试 */
const PREFETCH_RETRY_MS = 5 * 60_000;

export function createCursorAccount() {
  const { cursorUsage } = api;
  const cache = createUsageCache();
  // 额度先用上次缓存的值秒出，新数据到了再更新；缓存里有额度说明之前配置过账号
  const cachedQuota = cache.loadQuota();
  const state = createStore({ configured: cachedQuota ? true : null, localOnly: false, quota: cachedQuota, error: null });
  let revision = 0;
  let refreshing = false;
  let refreshedAt = 0;
  let prefetching = false;
  const prefetchTried = new Map();

  /** 把还没有缓存的“今天 / 本周 / 本月”第一页明细先取回来存好，这样第一次打开弹窗也能直接显示，不用干等 */
  async function prefetchUsage() {
    if (prefetching) return;
    prefetching = true;
    const requestRevision = revision;
    try {
      const saved = cache.loadRange();
      const order = [saved, ...USAGE_RANGES.map(({ id }) => id).filter((id) => id !== saved)];
      for (const range of order) {
        if (requestRevision !== revision || !state.get('configured')) return;
        if (cache.loadEvents(range) || Date.now() - (prefetchTried.get(range) ?? 0) < PREFETCH_RETRY_MS) continue;
        prefetchTried.set(range, Date.now());
        try {
          const page = await cursorUsage.events({ range });
          if (requestRevision === revision && page.range === range) cache.saveEvents(page);
        } catch { /* 预取失败不打扰用户，打开弹窗时会正常请求并提示 */ }
      }
    } finally {
      prefetching = false;
    }
  }

  /** fresh：用户点了“刷新”，绕过服务端 45 秒缓存 */
  async function refreshQuota({ fresh = false } = {}) {
    if (!state.get('configured') || refreshing) return;
    const requestRevision = revision;
    refreshing = true;
    try {
      const { quota } = await cursorUsage.summary(fresh);
      if (requestRevision !== revision) return;
      refreshedAt = Date.now();
      cache.saveQuota(quota);
      state.set({ quota, error: null });
      void prefetchUsage();
    } catch (error) {
      if (requestRevision !== revision) return;
      const invalid = error.status === 401 || error.status === 409;
      if (invalid) cache.clear();
      state.set({ error, quota: invalid ? null : state.get('quota') });
    } finally {
      refreshing = false;
    }
  }

  async function updateAccount(action) {
    const { configured, quota = null } = await action();
    revision++;
    cache.clear(); // 换了账号：旧账号缓存的额度和明细都不能再显示
    cache.saveQuota(quota);
    state.set({ configured, quota, error: null });
  }

  const initialRevision = revision;
  void cursorUsage.settings().then(({ configured }) => {
    if (revision !== initialRevision) return;
    if (!configured) cache.clear();
    state.set({ configured, quota: configured ? state.get('quota') : null });
    void refreshQuota();
  }).catch(error => {
    if (revision !== initialRevision) return;
    state.set({ localOnly: error.status === 403, error });
  });

  // 页面开着时每分钟刷新一次；切回页面（或窗口重新获得焦点）也补一次，免得看到的是后台睡眠前的旧数值
  const resume = () => {
    if (!document.hidden && Date.now() - refreshedAt >= RESUME_REFRESH_MS) void refreshQuota();
  };
  window.setInterval(() => { if (!document.hidden) void refreshQuota(); }, POLL_MS);
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('focus', resume);

  return {
    state,
    cache,
    refreshQuota,
    saveToken: (token) => updateAccount(() => cursorUsage.save(token)),
    removeToken: () => updateAccount(cursorUsage.remove),
    markTokenExpired(error) {
      revision++;
      cache.clear();
      state.set({ quota: null, error });
    },
  };
}
