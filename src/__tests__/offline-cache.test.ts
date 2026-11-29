/**
 * 页面的本机缓存（offline-cache.js）和后台同步（offline-sync.js）：
 * 服务连不上时，页面靠它显示之前存下的对话。
 */
import { jest } from '@jest/globals';
import { createIdbBackend, createOfflineCache, stampOf } from '../static/js/core/offline-cache.js';
import { createOfflineSync } from '../static/js/core/offline-sync.js';

type Thread = { id: string; updatedAt: number; messageCount: number };
const thread = (id: string, updatedAt: number, messageCount = 1): Thread => ({ id, updatedAt, messageCount });
const msg = (id: string) => ({ id, role: 'ai', kind: 'report', text: id, ts: 1 });

/** 内存版“键值存储”，行为和 IndexedDB 封装一致 */
function memoryBackend() {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (k: string) => structuredClone(data.get(k)),
    set: async (k: string, v: unknown) => void data.set(k, structuredClone(v)),
    delete: async (k: string) => void data.delete(k),
    keys: async () => [...data.keys()],
  };
}

describe('本机缓存：对话列表和消息', () => {
  test('存下来的对话列表和消息，之后能原样读回', async () => {
    const cache = createOfflineCache(memoryBackend());
    expect(await cache.loadThreads()).toBeUndefined();
    expect(await cache.loadMessages('t1')).toBeUndefined();

    await cache.saveThreads([thread('t1', 5)]);
    await cache.saveMessages('t1', [msg('m1'), msg('m2')], '5:2');

    expect(await cache.loadThreads()).toEqual([thread('t1', 5)]);
    const cached = await cache.loadMessages('t1');
    expect(cached?.list.map((m: { id: string }) => m.id)).toEqual(['m1', 'm2']);
    expect(cached?.stamp).toBe('5:2');
  });

  test('prune：只留下服务端还有的对话，对话列表本身不动', async () => {
    const backend = memoryBackend();
    const cache = createOfflineCache(backend);
    await cache.saveThreads([thread('a', 1), thread('b', 1)]);
    await cache.saveMessages('a', [msg('1')], 's');
    await cache.saveMessages('b', [msg('2')], 's');

    await cache.prune(new Set(['a']));

    expect(await cache.loadMessages('a')).toBeDefined();
    expect(await cache.loadMessages('b')).toBeUndefined();
    expect(await cache.loadThreads()).toBeDefined();
  });

  test('remove：删掉某个对话的缓存', async () => {
    const cache = createOfflineCache(memoryBackend());
    await cache.saveMessages('a', [msg('1')], 's');
    await cache.remove('a');
    expect(await cache.loadMessages('a')).toBeUndefined();
  });

  test('读写出错一律当“没有缓存”，不抛异常', async () => {
    const broken = {
      get: async () => { throw new Error('boom'); },
      set: async () => { throw new Error('boom'); },
      delete: async () => { throw new Error('boom'); },
      keys: async () => { throw new Error('boom'); },
    };
    const cache = createOfflineCache(broken);
    await expect(cache.saveThreads([thread('a', 1)])).resolves.toBeUndefined();
    await expect(cache.loadThreads()).resolves.toBeUndefined();
    await expect(cache.loadMessages('a')).resolves.toBeUndefined();
    await expect(cache.prune(new Set())).resolves.toBeUndefined();
  });

  test('没有 IndexedDB（隐私模式 / Node 环境）：缓存不可用但调用都安全', async () => {
    expect(createIdbBackend(undefined)).toBeNull();
    const cache = createOfflineCache(null);
    expect(cache.available).toBe(false);
    await expect(cache.loadThreads()).resolves.toBeUndefined();
    await expect(cache.saveMessages('a', [], 's')).resolves.toBeUndefined();
  });

  test('stampOf：新消息会让指纹变化', () => {
    expect(stampOf(thread('a', 5, 2))).not.toBe(stampOf(thread('a', 6, 3)));
    expect(stampOf(thread('a', 5, 2))).toBe(stampOf(thread('a', 5, 2)));
  });
});

describe('后台同步：把服务端的对话存一份到本机', () => {
  function setup(threads: Thread[], loaded: Record<string, unknown[]> = {}) {
    const backend = memoryBackend();
    const cache = createOfflineCache(backend);
    const server: Record<string, unknown[]> = {};
    for (const t of threads) server[t.id] = [msg(`${t.id}-m`)];
    const fetchMessages = jest.fn(async (id: string) => {
      if (!server[id]) throw new Error('对话不存在');
      return server[id];
    });
    const current = { threads };
    const sync = createOfflineSync({
      cache,
      fetchMessages,
      getThreads: () => current.threads,
      getLoaded: (id: string) => loaded[id],
      delay: 0,
      pause: 0,
      limit: 3,
    });
    return { cache, backend, fetchMessages, sync, current, server };
  }
  const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

  test('拿到对话列表后：把没缓存的最近几个对话的消息预取下来（超过上限的不取）', async () => {
    const threads = [thread('t1', 1), thread('t2', 2), thread('t3', 3), thread('t4', 4)];
    const { cache, fetchMessages, sync } = setup(threads);

    sync.afterThreads(threads);
    await sync.idle();

    expect(fetchMessages.mock.calls.map((c) => c[0])).toEqual(['t4', 't3', 't2']);
    expect((await cache.loadMessages('t4'))?.stamp).toBe('4:1');
    expect(await cache.loadMessages('t1')).toBeUndefined();
  });

  test('缓存已经是最新的对话不会重复取；有新消息（指纹变了）的才重新取', async () => {
    const threads = [thread('t1', 1), thread('t2', 2)];
    const { fetchMessages, sync, current } = setup(threads);
    sync.afterThreads(threads);
    await sync.idle();
    fetchMessages.mockClear();

    sync.afterThreads(threads);
    await sync.idle();
    expect(fetchMessages).not.toHaveBeenCalled();

    current.threads = [thread('t1', 9, 2), thread('t2', 2)];
    sync.afterThreads(current.threads);
    await sync.idle();
    expect(fetchMessages.mock.calls.map((c) => c[0])).toEqual(['t1']);
  });

  test('服务端已经删掉的对话，缓存也一起清掉', async () => {
    const threads = [thread('t1', 1), thread('t2', 2)];
    const { cache, sync } = setup(threads);
    sync.afterThreads(threads);
    await sync.idle();

    sync.afterThreads([thread('t2', 2)]);
    await sync.idle();

    expect(await cache.loadMessages('t1')).toBeUndefined();
    expect(await cache.loadMessages('t2')).toBeDefined();
  });

  test('预取遇到失败（服务没了）就停手，不会对着死掉的服务一个个重试', async () => {
    const threads = [thread('t1', 1), thread('t2', 2), thread('t3', 3)];
    const { fetchMessages, sync } = setup(threads);
    fetchMessages.mockRejectedValue(new Error('Failed to fetch'));

    sync.afterThreads(threads);
    await sync.idle();

    expect(fetchMessages).toHaveBeenCalledTimes(1);
  });

  test('页面里已加载的对话：直接存内存里的消息，不用再向服务端要', async () => {
    const threads = [thread('t1', 1)];
    const loaded = { t1: [msg('a'), msg('b')] };
    const { cache, fetchMessages, sync } = setup(threads, loaded);

    sync.afterThreads(threads);
    await sync.idle();

    expect(fetchMessages).not.toHaveBeenCalled();
    expect((await cache.loadMessages('t1'))?.list).toHaveLength(2);
  });

  test('消息变化：防抖后把已加载的消息存下来，连续变化只写最后一次', async () => {
    const threads = [thread('t1', 1)];
    const loaded: Record<string, unknown[]> = { t1: [msg('a')] };
    const { cache, sync } = setup(threads, loaded);
    const spy = jest.spyOn(cache, 'saveMessages');

    sync.messagesChanged('t1');
    loaded.t1.push(msg('b'));
    sync.messagesChanged('t1');
    sync.messagesChanged('t1');
    await wait();
    await sync.idle();

    expect(spy).toHaveBeenCalledTimes(1);
    expect((await cache.loadMessages('t1'))?.list).toHaveLength(2);
  });

  test('没加载的对话来了新消息（元信息变了）：把缓存跟上；没变化就不动', async () => {
    const threads = [thread('t1', 1)];
    const { cache, fetchMessages, sync, current, server } = setup(threads);
    sync.afterThreads(threads);
    await sync.idle();
    fetchMessages.mockClear();

    sync.messagesChanged('t1'); // 元信息没变：缓存已是最新
    await wait();
    await sync.idle();
    expect(fetchMessages).not.toHaveBeenCalled();

    server.t1 = [msg('x'), msg('y')];
    current.threads = [thread('t1', 8, 2)];
    sync.messagesChanged('t1');
    await wait();
    await sync.idle();
    expect(fetchMessages).toHaveBeenCalledTimes(1);
    expect((await cache.loadMessages('t1'))?.list).toHaveLength(2);
  });

  test('对话列表变化：防抖后存一份', async () => {
    const { cache, sync, current } = setup([thread('t1', 1)]);
    sync.threadsChanged();
    current.threads = [thread('t1', 1), thread('t2', 2)];
    sync.threadsChanged();
    await wait();
    await sync.idle();
    expect(await cache.loadThreads()).toHaveLength(2);
  });

  test('对话被删除：缓存清掉，等着的保存也取消', async () => {
    const threads = [thread('t1', 1)];
    const loaded = { t1: [msg('a')] };
    const { cache, sync } = setup(threads, loaded);
    sync.messagesChanged('t1');
    sync.remove('t1');
    await wait();
    await sync.idle();
    expect(await cache.loadMessages('t1')).toBeUndefined();
  });
});
