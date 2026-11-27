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
  queue: (id, text) =>
    request(`/api/threads/${enc(id)}/queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    }),
  /** 撤回还没被 AI 取走的指令，返回 { text }（原文，用来放回待发送区） */
  withdraw: (id, pendingId) =>
    request(`/api/threads/${enc(id)}/queue/${enc(pendingId)}`, { method: 'DELETE' }),
};
