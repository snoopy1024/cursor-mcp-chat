/**
 * 离线外壳 Service Worker（static/sw.js）：服务在线时永远拿最新页面文件并顺手存一份，
 * 连不上服务时用存下的那份；接口、Socket、图片完全不经过它。
 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ORIGIN = 'http://localhost:18053';
const SW_SOURCE = fs.readFileSync(path.resolve(process.cwd(), 'src/static/sw.js'), 'utf8');

type Handler = (event: Record<string, unknown>) => void;

function loadServiceWorker(fetchImpl: (input: string | { url: string }) => Promise<Response>) {
  const handlers: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name)!;
    return {
      match: async (key: string) => map.get(key)?.clone(),
      put: async (key: string, res: Response) => void map.set(key, res.clone()),
    };
  };
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Handler) => void (handlers[type] = fn),
    skipWaiting: jest.fn(),
    clients: { claim: jest.fn(async () => {}) },
  };
  vm.runInNewContext(SW_SOURCE, { self, caches, fetch: fetchImpl, URL, Promise });

  /** 触发一次 fetch 事件；返回 SW 给出的响应（没有接管这个请求返回 undefined） */
  async function request(url: string, init: { method?: string; mode?: string } = {}) {
    let answer: Promise<Response> | undefined;
    handlers.fetch({
      request: { method: init.method ?? 'GET', url, mode: init.mode ?? 'cors' },
      respondWith: (p: Promise<Response>) => void (answer = p),
    });
    return answer;
  }
  async function message(data: unknown) {
    let done: Promise<unknown> = Promise.resolve();
    handlers.message({ data, waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;
  }
  const cached = async (key: string) => (await open('mcp-chat-shell-v1')).match(key);

  return { handlers, stores, self, request, message, cached };
}

const ok = (body: string, status = 200) => new Response(body, { status });
const down = () => Promise.reject(new TypeError('Failed to fetch'));

describe('离线外壳：哪些请求归它管', () => {
  const sw = () => loadServiceWorker(async () => ok('x'));

  test.each([
    ['/api/threads'],
    ['/api/threads/t1/messages'],
    ['/api/threads/t1/files/a.png'],
    ['/socket.io/?EIO=4&transport=polling'],
  ])('%s 原样走网络，不经过它', async (p) => {
    expect(await sw().request(ORIGIN + p)).toBeUndefined();
  });

  test('POST 等非 GET 请求不管', async () => {
    expect(await sw().request(`${ORIGIN}/js/main.js`, { method: 'POST' })).toBeUndefined();
  });

  test('别的站点的资源不管', async () => {
    expect(await sw().request('https://cdn.example.com/js/main.js')).toBeUndefined();
  });

  test.each([['/'], ['/index.html'], ['/js/main.js'], ['/css/tokens.css'], ['/vendor/marked.umd.js'], ['/img/favicon.svg'], ['/socket.io/socket.io.js']])(
    '%s 是页面外壳，归它管',
    async (p) => {
      expect(await sw().request(ORIGIN + p)).toBeDefined();
    }
  );
});

describe('离线外壳：网络优先，连不上才用存下的', () => {
  test('服务在线：返回最新内容并存一份；之后服务不在线，用存下的那份', async () => {
    let online = true;
    const sw = loadServiceWorker(() => (online ? Promise.resolve(ok('v1')) : down()));

    const first = await (await sw.request(`${ORIGIN}/js/main.js`))!;
    expect(await first.text()).toBe('v1');

    online = false;
    const offline = await (await sw.request(`${ORIGIN}/js/main.js`))!;
    expect(await offline.text()).toBe('v1');
  });

  test('升级后服务在线：拿到的是新版本，不会一直用旧缓存', async () => {
    let body = 'old';
    const sw = loadServiceWorker(() => Promise.resolve(ok(body)));
    await (await sw.request(`${ORIGIN}/js/main.js`))!;
    body = 'new';
    expect(await (await (await sw.request(`${ORIGIN}/js/main.js`))!).text()).toBe('new');
    expect(await (await sw.cached('/js/main.js'))!.text()).toBe('new');
  });

  test('页面导航（包括 /?session=xxx）统一存成同一份首页；离线打开任意地址都能回到首页', async () => {
    let online = true;
    const sw = loadServiceWorker(() => (online ? Promise.resolve(ok('<html>index</html>')) : down()));
    await (await sw.request(`${ORIGIN}/?session=abc`, { mode: 'navigate' }))!;
    expect(await sw.cached('/')).toBeDefined();
    expect(await sw.cached('/?session=abc')).toBeUndefined();

    online = false;
    const page = await (await sw.request(`${ORIGIN}/?session=other`, { mode: 'navigate' }))!;
    expect(await page.text()).toBe('<html>index</html>');
  });

  test('服务不在线、又从没存过：照常失败，不假装有内容', async () => {
    const sw = loadServiceWorker(down);
    await expect(sw.request(`${ORIGIN}/js/never.js`)).rejects.toThrow('Failed to fetch');
  });

  test('服务在线但报 5xx：有存下的就用存下的', async () => {
    let status = 200;
    const sw = loadServiceWorker(() => Promise.resolve(ok(status === 200 ? 'good' : 'oops', status)));
    await (await sw.request(`${ORIGIN}/js/a.js`))!;
    status = 503;
    expect(await (await (await sw.request(`${ORIGIN}/js/a.js`))!).text()).toBe('good');
  });

  test('404 之类的错误响应原样返回，也不会存起来', async () => {
    const sw = loadServiceWorker(() => Promise.resolve(ok('nope', 404)));
    const res = await (await sw.request(`${ORIGIN}/js/missing.js`))!;
    expect(res.status).toBe(404);
    expect(await sw.cached('/js/missing.js')).toBeUndefined();
  });
});

describe('离线外壳：预热与更新', () => {
  test('页面发来已加载的文件清单：没存过的补存，存过的跳过，不是外壳的忽略', async () => {
    const fetched: string[] = [];
    const sw = loadServiceWorker((input) => {
      fetched.push(typeof input === 'string' ? input : input.url);
      return Promise.resolve(ok('body'));
    });
    await (await sw.request(`${ORIGIN}/js/main.js`))!; // 已存过
    fetched.length = 0;

    await sw.message({
      type: 'warm',
      urls: [
        `${ORIGIN}/js/main.js`,
        `${ORIGIN}/js/core/state.js`,
        `${ORIGIN}/`,
        `${ORIGIN}/api/threads`,
        'https://cdn.example.com/js/x.js',
      ],
    });

    expect(fetched.sort()).toEqual([`${ORIGIN}/`, `${ORIGIN}/js/core/state.js`]);
    expect(await sw.cached('/js/core/state.js')).toBeDefined();
    expect(await sw.cached('/')).toBeDefined();
    expect(await sw.cached('/api/threads')).toBeUndefined();
  });

  test('预热时服务不在线：静默跳过，不报错', async () => {
    const sw = loadServiceWorker(down);
    await expect(sw.message({ type: 'warm', urls: [`${ORIGIN}/js/main.js`] })).resolves.toBeUndefined();
  });

  test('别的消息忽略', async () => {
    const fetchImpl = jest.fn(async () => ok('x'));
    const sw = loadServiceWorker(fetchImpl);
    await sw.message({ type: 'other' });
    await sw.message(null);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('激活时清掉旧版本的缓存，并立刻接管已打开的页面', async () => {
    const sw = loadServiceWorker(async () => ok('x'));
    sw.stores.set('mcp-chat-shell-v0', new Map());
    sw.stores.set('mcp-chat-shell-v1', new Map());

    let done: Promise<unknown> = Promise.resolve();
    sw.handlers.activate({ waitUntil: (p: Promise<unknown>) => void (done = p) });
    await done;

    expect([...sw.stores.keys()]).toEqual(['mcp-chat-shell-v1']);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });
});
