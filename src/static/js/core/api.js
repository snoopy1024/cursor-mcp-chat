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

export const api = {
  threads: () => request('/api/threads').then((d) => d.threads),
  messages: (id) => request(`/api/threads/${enc(id)}/messages`).then((d) => d.messages),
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
  /** 撤回还没被 AI 取走的指令，返回 { text, images }（原文和图片引用，用来放回待发送区） */
  withdraw: (id, pendingId) =>
    request(`/api/threads/${enc(id)}/queue/${enc(pendingId)}`, { method: 'DELETE' }),
};
