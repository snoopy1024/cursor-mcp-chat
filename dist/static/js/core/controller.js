// 控制器：把 Socket 事件、REST 数据、状态仓库、各挂件串起来
import { store, markSeen, persistSound } from './state.js';
import { bus } from './bus.js';
import { api } from './api.js';
import { outbox } from './outbox.js';
import { presence } from './thread-state.js';
import { connectSocket } from './socket.js';
import { createOfflineCache } from './offline-cache.js';
import { createOfflineSync } from './offline-sync.js';
import { toast } from '../widgets/toast.js';
import { notifyNewReport } from '../widgets/notify.js';

// 服务答了但报错（如对话已被删）用服务端的话；根本没连上（Failed to fetch / 超时）说明是服务不在线
const loadFailureText = (e) => (e?.status ? e.message : '服务暂时连不上，这个对话也还没缓存到本机；连上后会自动加载。');

export function createController() {
  // 本机缓存：服务连不上时，页面用它显示之前存下的对话（见 offline-cache.js / offline-sync.js）
  const cache = createOfflineCache();
  const sync = createOfflineSync({
    cache,
    fetchMessages: api.messages,
    getThreads: () => store.get('threads'),
    getLoaded: (id) => store.get('messages')[id],
  });
  store.on('threads', () => sync.threadsChanged());

  // 有数据是从缓存读的、或有请求失败：下次连上服务时要重新拉一遍
  let dirty = false;

  const upsertThread = (meta) => {
    const threads = store.get('threads');
    const i = threads.findIndex((t) => t.id === meta.id);
    const next = threads.slice();
    if (i >= 0) next[i] = meta;
    else next.push(meta);
    store.set({ threads: next });
    sync.messagesChanged(meta.id); // 可能来了新消息：没加载的对话也把缓存跟上
  };

  const setMessageError = (id, text) => {
    const errors = { ...store.get('messageErrors') };
    if (text) errors[id] = text;
    else delete errors[id];
    store.set({ messageErrors: errors });
  };

  /** 读不到服务端的消息：页面里已有就继续用；否则读本机缓存；都没有才报错。返回 false 表示这次没从服务端拿到 */
  async function loadMessagesLocally(id, error) {
    dirty = true;
    if (!store.get('messages')[id]) {
      const cached = await cache.loadMessages(id);
      if (cached?.list) {
        store.get('messages')[id] = cached.list;
        store.touch('messages');
      } else {
        setMessageError(id, loadFailureText(error));
        if (error?.status) toast(`加载消息失败：${error.message}`, 'error');
      }
      if (store.get('activeId') === id) bus.emit('messages:reset');
    }
    return false;
  }

  async function loadMessages(id) {
    let list;
    try {
      list = await api.messages(id);
    } catch (e) {
      return loadMessagesLocally(id, e);
    }
    store.get('messages')[id] = list;
    if (store.get('messageErrors')[id]) setMessageError(id, '');
    outbox.reconcile(id, list); // 断线期间其实已经送到的，别再显示成“发送中/失败”
    store.touch('messages');
    sync.messagesChanged(id);
    if (store.get('activeId') === id) bus.emit('messages:reset');
    return true;
  }

  async function selectThread(id) {
    store.set({ activeId: id, sidebarOpen: false });
    const meta = store.get('threads').find((t) => t.id === id);
    if (meta) markSeen(id, meta.lastAiAt || Date.now());
    await loadMessages(id);
  }

  /** 拉最新的对话列表。连不上时：页面里已有就继续用，页面还是空的就读本机缓存 */
  async function refreshThreads() {
    try {
      const threads = await api.threads();
      store.set({ threads });
      sync.afterThreads(threads);
      return true;
    } catch (e) {
      dirty = true;
      if (store.get('threads').length) return false;
      const cached = await cache.loadThreads();
      if (cached?.length) store.set({ threads: cached });
      else toast(`加载对话列表失败：${e.message}`, 'error');
      return false;
    }
  }

  /** 连上（或重新连上）服务后：补拉断线期间错过的内容，换掉缓存里的旧数据 */
  async function resync() {
    dirty = false; // 下面任何一步失败都会重新置位
    await refreshThreads();
    const id = store.get('activeId');
    if (id && store.get('threads').some((t) => t.id === id)) return void (await loadMessages(id));
    // 没打开任何对话，或断线期间它被删了：重新挑一个
    const next = pickInitialThread();
    if (next) await selectThread(next);
    else if (id) store.set({ activeId: null });
  }

  function pickInitialThread() {
    const threads = store.get('threads');
    const session = new URLSearchParams(location.search).get('session');
    const bySession = session && threads.find((t) => t.waitingSessionId === session || t.lastSessionId === session);
    const target = bySession || threads.find((t) => presence(t) === 'result') || [...threads].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return target?.id ?? null;
  }

  let everConnected = false;

  const socket = connectSocket({
    async onConnect() {
      const reconnected = everConnected;
      everConnected = true;
      store.set({ connected: true, linkKnown: true });
      // 断线重连，或之前是靠本机缓存显示的：补拉错过的内容
      if (reconnected || dirty) await resync();
    },
    onConnectError() {
      store.set({ linkKnown: true });
    },
    onDisconnect() {
      store.set({ connected: false, linkKnown: true });
      bus.emit('reply:lost', '连接中断，请等待重连后重试');
    },
    onThread: upsertThread,
    onMessage({ threadId, message }) {
      const loaded = store.get('messages')[threadId];
      if (loaded && !loaded.some((m) => m.id === message.id)) {
        loaded.push(message);
        store.touch('messages');
        sync.messagesChanged(threadId);
        bus.emit('message:new', { threadId, message });
      }
      // 服务端推回了我们发的那条：它已经是正式消息，“发送中”的气泡可以撤掉了
      if (message.role === 'user') outbox.settle(threadId, message);
      if (message.role === 'ai' && message.kind === 'report') {
        const watching = document.hasFocus() && !document.hidden && threadId === store.get('activeId');
        if (watching) markSeen(threadId, message.ts);
        else {
          const meta = store.get('threads').find((t) => t.id === threadId);
          notifyNewReport(meta || { id: threadId, title: '新消息' }, message);
        }
        // 没有任何打开的对话时，自动打开这条
        if (!store.get('activeId')) selectThread(threadId);
      }
    },
    onMessageUpdate({ threadId, message }) {
      const loaded = store.get('messages')[threadId];
      const i = loaded ? loaded.findIndex((m) => m.id === message.id) : -1;
      if (i >= 0) {
        loaded[i] = message;
        store.touch('messages');
        sync.messagesChanged(threadId);
        bus.emit('message:update', { threadId, message });
      }
    },
    onThreadRemoved({ id }) {
      const threads = store.get('threads').filter((t) => t.id !== id);
      delete store.get('messages')[id];
      sync.remove(id);
      store.set({ threads });
      if (store.get('activeId') === id) {
        const next = [...threads].sort((a, b) => b.updatedAt - a.updatedAt)[0];
        if (next) selectThread(next.id);
        else store.set({ activeId: null });
      }
    },
    onSubmitted(p) {
      bus.emit('reply:ack', p);
      if (p?.queued) toast(p.message || '已排队', 'ok');
    },
    onSubmitError(p) {
      bus.emit('reply:error', p?.error);
    },
  });

  // 页面重新获得焦点：当前对话视为已读
  window.addEventListener('focus', () => {
    const t = store.get('threads').find((x) => x.id === store.get('activeId'));
    if (t) markSeen(t.id, t.lastAiAt || Date.now());
  });

  return {
    async init() {
      await refreshThreads();
      const id = pickInitialThread();
      if (id) await selectThread(id);
    },
    selectThread,
    async deleteThread(id) {
      try {
        await api.remove(id);
      } catch (e) {
        toast(e.message, 'error');
      }
    },
    /** 改标题：成功后以服务端返回为准；失败弹提示，返回是否成功 */
    async renameThread(id, title) {
      try {
        upsertThread(await api.rename(id, title));
        return true;
      } catch (e) {
        toast(e.message, 'error');
        return false;
      }
    },
    setSound(on) {
      persistSound(on);
      store.set({ soundOn: on });
    },
    /** 通过 websocket 发出回复；返回 false 表示没发出去（连接已断） */
    sendReply({ threadId, sessionId, text, images, end }) {
      return socket.sendReply({
        sessionId,
        threadId,
        text,
        images,
        timestamp: Date.now(),
        endConversation: end || undefined,
      });
    },
  };
}
