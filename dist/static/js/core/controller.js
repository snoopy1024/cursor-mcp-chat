// 控制器：把 Socket 事件、REST 数据、状态仓库、各挂件串起来
import { store, markSeen, persistSound } from './state.js';
import { bus } from './bus.js';
import { api } from './api.js';
import { outbox } from './outbox.js';
import { presence } from './thread-state.js';
import { connectSocket } from './socket.js';
import { toast } from '../widgets/toast.js';
import { notifyNewReport } from '../widgets/notify.js';

export function createController() {
  const upsertThread = (meta) => {
    const threads = store.get('threads');
    const i = threads.findIndex((t) => t.id === meta.id);
    const next = threads.slice();
    if (i >= 0) next[i] = meta;
    else next.push(meta);
    store.set({ threads: next });
  };

  async function loadMessages(id) {
    try {
      const list = await api.messages(id);
      store.get('messages')[id] = list;
      outbox.reconcile(id, list); // 断线期间其实已经送到的，别再显示成“发送中/失败”
      store.touch('messages');
      if (store.get('activeId') === id) bus.emit('messages:reset');
    } catch (e) {
      toast(`加载消息失败：${e.message}`, 'error');
    }
  }

  async function selectThread(id) {
    store.set({ activeId: id, sidebarOpen: false });
    const meta = store.get('threads').find((t) => t.id === id);
    if (meta) markSeen(id, meta.lastAiAt || Date.now());
    await loadMessages(id);
  }

  async function refreshThreads() {
    try {
      store.set({ threads: await api.threads() });
    } catch (e) {
      // 后端还是旧版本（没有 /api/threads）：退回旧版页面，保证仍能回复 AI
      if (e.status === 404 && !location.pathname.startsWith('/legacy')) {
        location.replace(`/legacy/${location.search}`);
        return;
      }
      toast(`加载对话列表失败：${e.message}`, 'error');
    }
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
      store.set({ connected: true });
      if (reconnected) {
        // 断线重连：补拉断线期间错过的内容
        await refreshThreads();
        const id = store.get('activeId');
        if (id) await loadMessages(id);
      }
    },
    onDisconnect() {
      store.set({ connected: false });
      bus.emit('reply:error', '连接中断，请等待重连后重试');
    },
    onThread: upsertThread,
    // 用户在某个对话上有操作，它的「无人响应就结束」时刻往后推了
    onDeadline({ id, deadlineAt }) {
      const meta = store.get('threads').find((t) => t.id === id);
      if (meta && meta.status === 'waiting') upsertThread({ ...meta, deadlineAt });
    },
    onMessage({ threadId, message }) {
      const loaded = store.get('messages')[threadId];
      if (loaded && !loaded.some((m) => m.id === message.id)) {
        loaded.push(message);
        store.touch('messages');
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
        bus.emit('message:update', { threadId, message });
      }
    },
    onThreadRemoved({ id }) {
      const threads = store.get('threads').filter((t) => t.id !== id);
      delete store.get('messages')[id];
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
    reportActivity() {
      // 用户的操作算给他正在看的那个对话
      socket.reportActivity(store.get('activeId'));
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
