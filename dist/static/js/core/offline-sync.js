// 把服务端的对话悄悄同步一份到本机缓存（offline-cache.js），让“连不上服务”时也有东西可看：
//   - 对话列表变了：防抖后存一份
//   - 页面里已加载的对话来了新消息：防抖后把整段消息存一份
//   - 拿到最新对话列表后：清掉已被删除的对话，把最近的几个还没缓存（或已过期）的对话也预取下来
// 所有写入排成一条队，一件一件做，不和页面抢带宽；预取遇到失败（服务没了）就停手。
import { stampOf } from './offline-cache.js';

export const PREFETCH_LIMIT = 30; // 只预取最近有动静的这么多个对话

export function createOfflineSync({
  cache,
  fetchMessages,   // (id) => Promise<消息数组>
  getThreads,      // () => 当前对话列表
  getLoaded,       // (id) => 页面里已加载的消息数组 | undefined
  delay = 800,     // 防抖：连续变化只存最后一次
  pause = 30,      // 预取两个对话之间的间隔
  limit = PREFETCH_LIMIT,
}) {
  const timers = new Map();
  let chain = Promise.resolve();
  let aborted = false;

  const enqueue = (job) => {
    chain = chain.then(job).catch(() => {});
    return chain;
  };
  const debounce = (key, job) => {
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        enqueue(job);
      }, delay)
    );
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function saveOne(id) {
    const loaded = getLoaded(id);
    const meta = getThreads().find((t) => t.id === id);
    if (loaded) return void (await cache.saveMessages(id, loaded, meta ? stampOf(meta) : ''));
    if (!meta) return;
    const cached = await cache.loadMessages(id);
    if (cached?.stamp === stampOf(meta)) return; // 缓存已是最新
    await prefetchOne(meta);
  }

  async function prefetchOne(meta) {
    if (aborted) return;
    try {
      const list = await fetchMessages(meta.id);
      await cache.saveMessages(meta.id, list, stampOf(meta));
    } catch {
      aborted = true; // 服务不可用 / 对话已被删：这一轮不再继续
    }
    await sleep(pause);
  }

  return {
    /** 对话列表变了（含 Socket 推来的更新） */
    threadsChanged() {
      debounce('threads', () => cache.saveThreads(getThreads()));
    },

    /** 某个对话的消息变了，或它的元信息变了（可能来了新消息） */
    messagesChanged(id) {
      debounce(`messages:${id}`, () => saveOne(id));
    },

    /** 拿到了服务端最新的对话列表：清理已删除的，预取最近的 */
    afterThreads(threads) {
      aborted = false;
      enqueue(() => cache.prune(new Set(threads.map((t) => t.id))));
      const recent = [...threads].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
      for (const meta of recent) {
        enqueue(async () => {
          if (aborted) return;
          const loaded = getLoaded(meta.id);
          if (loaded) return void (await cache.saveMessages(meta.id, loaded, stampOf(meta)));
          const cached = await cache.loadMessages(meta.id);
          if (cached?.stamp !== stampOf(meta)) await prefetchOne(meta);
        });
      }
    },

    /** 对话被删除 */
    remove(id) {
      clearTimeout(timers.get(`messages:${id}`));
      timers.delete(`messages:${id}`);
      enqueue(() => cache.remove(id));
    },

    /** 等队列里已排上的活都做完（测试用） */
    idle: () => chain,
  };
}
