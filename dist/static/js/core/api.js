async function request(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const enc = encodeURIComponent;
const READ_TIMEOUT_MS = 10000;
const readOptions = () => ({ signal: AbortSignal.timeout?.(READ_TIMEOUT_MS) });
export const cursorUsageRestartHint = '请在 Cursor 中重启 MCP 服务，然后刷新此页。';
const cursorUsageRequest = (path, opts = {}) =>
  request(`/api/cursor-usage/${path}`, {
    ...opts,
    headers: { 'X-Feedback-Client': 'cursor-usage', ...opts.headers },
    cache: 'no-store',
  }).catch(error => {
    if (error.status === 404) error.message = cursorUsageRestartHint;
    throw error;
  });

export const api = {
  cursorUsage: {
    settings: () => cursorUsageRequest('settings'),
    save: (token) => cursorUsageRequest('settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
    remove: () => cursorUsageRequest('settings', { method: 'DELETE' }),
    summary: (fresh = false) => cursorUsageRequest(`summary${fresh ? '?fresh=1' : ''}`),
    /** 第一页不用带 end；翻页时带上第一页返回的 end，保证各页是同一个时间范围。fresh：绕过服务端缓存 */
    events: ({ range, page = 1, end, fresh = false }) => cursorUsageRequest(
      `events?range=${range}&page=${page}${end == null ? '' : `&end=${end}`}${fresh ? '&fresh=1' : ''}`),
  },
  // 读列表 / 读消息带超时：服务卡住时别让页面一直停在“加载中…”，超时当作连不上，改读本机缓存（见 offline-cache.js）
  threads: () => request('/api/threads', readOptions()).then((d) => d.threads),
  messages: (id) => request(`/api/threads/${enc(id)}/messages`, readOptions()).then((d) => d.messages),
  remove: (id) => request(`/api/threads/${enc(id)}`, { method: 'DELETE' }),
  /** 改标题，返回更新后的线程信息 */
  rename: (id, title) =>
    request(`/api/threads/${enc(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }).then((d) => d.thread),
  /** 先上传图片（压缩/校验后存服务器），返回文件引用 [{ file, name, type, size, url }] */
  uploadImages: (id, images) =>
    request(`/api/threads/${enc(id)}/images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ images }),
    }).then((d) => d.images),
  /** 发出排队指令；images 是 uploadImages 返回的引用 */
  queue: (id, text, images = []) =>
    request(`/api/threads/${enc(id)}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, images: images.map(({ file, name }) => ({ file, name })) }),
    }),
  /** 核对一批路径：返回 [{ input, path, exists, kind?, size? }]（只允许本机访问） */
  statPaths: (paths) =>
    request('/api/paths/stat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths }),
    }).then((d) => d.items),
  /** 在服务所在的电脑上弹出系统选择框；kind: 'file' | 'folder'。返回 { cancelled, items: [{ path, kind, size? }] } */
  pickPaths: (kind) =>
    request('/api/paths/pick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind }),
    }).then(({ cancelled, items }) => ({ cancelled, items })),
  /** 撤回还没被 AI 取走的指令，返回 { text, images }（原文和图片引用，用来放回输入框） */
  withdraw: (id, pendingId) =>
    request(`/api/threads/${enc(id)}/queue/${enc(pendingId)}`, { method: 'DELETE' }),
};
