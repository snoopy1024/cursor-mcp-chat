// 发送中的消息：点了发送、服务端还没确认的这段时间，先在聊天里放一个“发送中”的气泡。
// 服务端确认（真正的消息推送回来）后，这个气泡就被真正的消息替换；发送失败就留在原地，标红并可重试。
// 只放在内存里：刷新页面后没发出去的就算了（想保留的内容请用「待发送」区）。
import { createStore } from './store.js';

const state = createStore({ items: [] });
let seq = 0;

const isSendKind = (m) => m.role === 'user' && (m.kind === 'reply' || m.kind === 'queued');
// 服务端存的是去掉首尾空白的文字 + 处理后的图片，按“文字相同 + 图片数相同”认出哪一条是自己发的
const same = (item, m) => item.text.trim() === (m.text || '').trim() && item.images.length === (m.images?.length || 0);

function patch(id, fields) {
  state.set({ items: state.get('items').map((it) => (it.id === id ? { ...it, ...fields } : it)) });
}

function remove(id) {
  const items = state.get('items');
  if (items.some((it) => it.id === id)) state.set({ items: items.filter((it) => it.id !== id) });
}

function removeMany(ids) {
  if (!ids.length) return;
  state.set({ items: state.get('items').filter((it) => !ids.includes(it.id)) });
}

export const outbox = {
  onChange: (fn) => state.on('items', fn),

  list: (threadId) => state.get('items').filter((it) => it.threadId === threadId),

  /**
   * 放进一条“发送中”的消息。
   * images：[{ name, url }] 只用来在气泡里显示缩略图；retry()：失败后点「重试」时调用
   */
  add(threadId, { text = '', images = [], retry }) {
    const item = {
      id: `o_${Date.now().toString(36)}_${(seq++).toString(36)}`,
      threadId,
      text,
      images,
      sentAt: Date.now(),
      status: 'sending', // sending | failed
      error: '',
      retry,
    };
    state.set({ items: [...state.get('items'), item] });
    return item;
  },

  sending: (id) => patch(id, { status: 'sending', error: '', sentAt: Date.now() }),
  fail: (id, error) => patch(id, { status: 'failed', error: error || '发送失败' }),
  remove,

  /** 服务端推来了一条用户消息：它就是我们发的那条，把对应的“发送中”气泡拿掉（失败的也算：说明其实送到了） */
  settle(threadId, message) {
    if (!isSendKind(message)) return;
    const mine = state.get('items').filter((it) => it.threadId === threadId && same(it, message));
    const hit = mine.find((it) => it.status === 'sending') ?? mine[0];
    if (hit) remove(hit.id);
  },

  /** 断线重连后补拉了整段消息：已经在里面的，说明当时其实送到了，只是没收到确认 */
  reconcile(threadId, messages) {
    const delivered = state
      .get('items')
      .filter((it) => it.threadId === threadId)
      .filter((it) => messages.some((m) => isSendKind(m) && !m.withdrawn && m.ts >= it.sentAt - 2000 && same(it, m)));
    removeMany(delivered.map((it) => it.id));
  },
};
