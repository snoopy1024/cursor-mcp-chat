// MCP-CHAT 离线外壳（Service Worker）：让服务不在线时，页面本身（HTML / JS / CSS）也能打开。
// 对话内容不在这里存，在页面自己的本机缓存里（js/core/offline-cache.js）。
//
// 策略是“网络优先”：服务在线就永远拿最新文件（升级后不会看到旧页面），同时顺手存一份；
// 连不上服务（进程没起 / Cursor 重启中）才用存下的那份。接口（/api/*）和 Socket 轮询完全不经过这里。
const CACHE = 'mcp-chat-shell-v1';

const SHELL_PATH = /^\/(js|css|vendor|img)\//;
const EXTRA_PATHS = ['/', '/index.html', '/socket.io/socket.io.js', '/favicon.ico'];

const isShellUrl = (url) =>
  url.origin === self.location.origin && (SHELL_PATH.test(url.pathname) || EXTRA_PATHS.includes(url.pathname));

// 页面导航（含 /?session=xxx 这类带参数的地址）都对应同一份 index.html
const cacheKey = (request, url) => (request.mode === 'navigate' ? '/' : url.pathname + url.search);

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request, url) {
  const cache = await caches.open(CACHE);
  const key = cacheKey(request, url);
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const stale = await cache.match(key);
    if (stale) return stale;
    throw error;
  }
  if (response.status === 200) {
    await cache.put(key, response.clone()).catch(() => {}); // 存不下（空间不够等）不影响正常返回
  } else if (response.status >= 500) {
    const stale = await cache.match(key);
    if (stale) return stale;
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!isShellUrl(url)) return; // 不是页面外壳（接口、Socket、对话里的图片…）：原样走网络
  event.respondWith(networkFirst(request, url));
});

// 第一次打开页面时，Service Worker 还没接管，页面用到的文件没被存下：页面把已加载的文件清单发过来，补存一遍
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'warm' || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      for (const raw of data.urls) {
        try {
          const url = new URL(raw, self.location.origin);
          if (!isShellUrl(url)) continue;
          const key = url.pathname === '/' ? '/' : url.pathname + url.search;
          if (await cache.match(key)) continue;
          const response = await fetch(url.href);
          if (response.status === 200) await cache.put(key, response);
        } catch {
          // 服务刚好不在线：下次打开页面再补
        }
      }
    })()
  );
});
