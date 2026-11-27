// 待发送区的数据：写好但还没发出去的指令（文字 + 最多 6 张图）。
// 按对话保存在浏览器本地（localStorage），刷新页面、误关窗口都不会丢。
// 图片不存 base64：加入待发送区时已经传到服务器，这里只存引用（file/url）。
import { createStore } from './store.js';
import { MAX_IMAGES } from './limits.js';

const KEY = 'cf_staged';
const MAX_PER_THREAD = 30;

const pickImage = ({ file, name, type, size, url }) => ({ file, name, type, size, url });
const normalize = (it) => ({ id: it.id, text: it.text || '', images: Array.isArray(it.images) ? it.images : [] });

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

const isEmpty = (it) => !it.text.trim() && !it.images.length;

export const staged = {
  /** 订阅任何变化（新增、编辑、删除） */
  onChange: (fn) => state.on('byThread', fn),

  list: (threadId) => ((threadId && state.get('byThread')[threadId]) || []).map(normalize),

  /** 新增一张卡片：{ text, images } 至少有一样；images 是服务器上的图片引用 */
  add(threadId, { text = '', images = [] } = {}) {
    const item = {
      id: newId(),
      text: String(text || '').trim(),
      images: images.slice(0, MAX_IMAGES).map(pickImage),
    };
    if (!threadId || isEmpty(item)) return null;
    commit(threadId, [...this.list(threadId), item].slice(-MAX_PER_THREAD));
    return item;
  },

  /** 修改卡片文字 / 图片；改完什么都没有了就删掉这张卡片 */
  update(threadId, id, patch) {
    const items = this.list(threadId)
      .map((it) => (it.id === id ? { ...it, ...patch, text: String(patch.text ?? it.text).trim() } : it))
      .filter((it) => !isEmpty(it));
    commit(threadId, items);
  },

  removeImage(threadId, id, file) {
    const item = this.list(threadId).find((it) => it.id === id);
    if (item) this.update(threadId, id, { images: item.images.filter((img) => img.file !== file) });
  },

  remove(threadId, id) {
    commit(threadId, this.list(threadId).filter((it) => it.id !== id));
  },

  /** 对话已经被删掉了：它的待发送卡片也一起清掉（只在拿到对话列表之后调用） */
  prune(validThreadIds) {
    const valid = new Set(validThreadIds);
    const byThread = state.get('byThread');
    const stale = Object.keys(byThread).filter((id) => !valid.has(id));
    stale.forEach((id) => commit(id, []));
  },
};
