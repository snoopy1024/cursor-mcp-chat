import { createStore } from './store.js';

const SEEN_KEY = 'cf_seen';
const SOUND_KEY = 'cf_sound';

function loadSeen() {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}');
  } catch {
    return {};
  }
}

export const store = createStore({
  threads: [],        // 线程元信息数组
  activeId: null,     // 当前打开的线程
  messages: {},       // threadId -> 消息数组（已加载的）
  messageErrors: {},  // threadId -> 这个对话的消息没加载出来的原因（服务连不上、本机也没缓存）
  connected: false,   // Socket 是否在线
  linkKnown: false,   // 已经知道连没连上了（第一次连接有结果之前别急着提示“连接中断”）
  sidebarOpen: false, // 移动端侧栏
  soundOn: localStorage.getItem(SOUND_KEY) !== '0',
  seen: loadSeen(),   // threadId -> 已读到的时间戳
});

export function persistSound(on) {
  localStorage.setItem(SOUND_KEY, on ? '1' : '0');
}

export function markSeen(threadId, ts = Date.now()) {
  const seen = { ...store.get('seen'), [threadId]: ts };
  localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  store.set({ seen });
}

export function activeThread() {
  const id = store.get('activeId');
  return store.get('threads').find((t) => t.id === id) || null;
}
