// 待发送区的数据：写好但还没发出去的指令。
// 按对话保存在浏览器本地（localStorage），刷新页面、误关窗口都不会丢。
import { createStore } from './store.js';

const KEY = 'cf_staged';
const MAX_PER_THREAD = 30;

function load() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const state = createStore({ byThread: load() });
let seq = 0;
const newId = () => `s_${Date.now().toString(36)}_${(seq++).toString(36)}`;

function commit(threadId, items) {
  const next = { ...state.get('byThread') };
  if (items.length) next[threadId] = items;
  else delete next[threadId];
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 存储满了/被禁用：仍然保留在内存里，只是刷新后会丢
  }
  state.set({ byThread: next });
}

export const staged = {
  /** 订阅任何变化（新增、编辑、删除） */
  onChange: (fn) => state.on('byThread', fn),

  list: (threadId) => (threadId && state.get('byThread')[threadId]) || [],

  add(threadId, text) {
    const clean = String(text || '').trim();
    if (!threadId || !clean) return null;
    const item = { id: newId(), text: clean };
    commit(threadId, [...this.list(threadId), item].slice(-MAX_PER_THREAD));
    return item;
  },

  update(threadId, id, text) {
    const clean = String(text || '').trim();
    if (!clean) return this.remove(threadId, id);
    commit(threadId, this.list(threadId).map((it) => (it.id === id ? { ...it, text: clean } : it)));
  },

  remove(threadId, id) {
    commit(threadId, this.list(threadId).filter((it) => it.id !== id));
  },
};
