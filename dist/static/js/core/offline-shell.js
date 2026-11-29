// 注册 Service Worker（/sw.js），让服务不在线时页面本身也能打开。
// 不支持的环境（非 localhost 的 http、部分内嵌浏览器）直接忽略：只是少了“离线打开页面”这一项。
const WARM_DELAY_MS = 1500;

export async function registerOfflineShell() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js');
    const reg = await navigator.serviceWorker.ready;
    // 等页面和图片都加载完，再把已经用到的文件清单交给 Service Worker 存下来
    if (document.readyState !== 'complete') await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }));
    await new Promise((resolve) => setTimeout(resolve, WARM_DELAY_MS));
    const urls = performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => name.startsWith(location.origin));
    reg.active?.postMessage({ type: 'warm', urls: [...urls, `${location.origin}/`] });
  } catch (e) {
    console.debug('[offline-shell] 未启用离线页面：', e);
  }
}
