// 本机浏览器里的对话缓存（IndexedDB）：对话列表 + 每个对话的消息各存一份。
// 服务连不上时（Cursor 重启、MCP 进程还没被调用、进程已退出），页面还能把之前存的对话读出来看。
// 缓存只是“最近一次看到的样子”，服务一连上就会被最新数据覆盖；任何读写失败都当作“没有缓存”，绝不影响正常使用。
const DB_NAME = 'mcp-chat-cache';
const STORE = 'kv';
const THREADS_KEY = 'threads';
const MSG_PREFIX = 'messages:';

/** IndexedDB 的最小封装：get / set / delete / keys。没有 IndexedDB（隐私模式等）返回 null */
export function createIdbBackend(factory = globalThis.indexedDB) {
  if (!factory) return null;
  let opening = null;

  const open = () => {
    opening ||= new Promise((resolve, reject) => {
      const req = factory.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('IndexedDB 被占用'));
    }).catch((e) => {
      opening = null; // 下次再试
      throw e;
    });
    return opening;
  };

  const run = async (mode, action) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };

  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    set: (key, value) => run('readwrite', (s) => s.put(value, key)),
    delete: (key) => run('readwrite', (s) => s.delete(key)),
    keys: () => run('readonly', (s) => s.getAllKeys()),
  };
}

/** 一个对话“消息有没有变”的指纹：新消息会让 updatedAt / messageCount 变化 */
export const stampOf = (thread) => `${thread.updatedAt}:${thread.messageCount}`;

export function createOfflineCache(backend = createIdbBackend()) {
  const safe = async (action, fallback) => {
    if (!backend) return fallback;
    try {
      return await action(backend);
    } catch {
      return fallback;
    }
  };

  return {
    available: Boolean(backend),

    /** 上次存下的对话列表；没有返回 undefined */
    loadThreads: () => safe(async (b) => (await b.get(THREADS_KEY))?.list, undefined),
    saveThreads: (list) => safe((b) => b.set(THREADS_KEY, { list, savedAt: Date.now() })),

    /** 某个对话上次存下的消息：{ list, stamp, savedAt }；没有返回 undefined */
    loadMessages: (id) => safe((b) => b.get(MSG_PREFIX + id), undefined),
    saveMessages: (id, list, stamp) => safe((b) => b.set(MSG_PREFIX + id, { list, stamp, savedAt: Date.now() })),
    remove: (id) => safe((b) => b.delete(MSG_PREFIX + id)),

    /** 只留下 liveIds 里还存在的对话（服务端已经删掉的，缓存也清掉） */
    prune: (liveIds) =>
      safe(async (b) => {
        for (const key of await b.keys()) {
          if (typeof key === 'string' && key.startsWith(MSG_PREFIX) && !liveIds.has(key.slice(MSG_PREFIX.length))) {
            await b.delete(key);
          }
        }
      }),
  };
}
