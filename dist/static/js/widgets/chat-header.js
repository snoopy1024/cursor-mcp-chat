// 顶部：标题 + 右侧「结束对话」按钮（AI 在等你回复时出现，文案带倒计时，见 end-chat.js）
// “AI 工作中”在消息流末尾（见 chat-tail.js）；断线只在侧栏标题行显示“重连中…”（见 thread-list.js），这里不再弹横幅
import { store, activeThread } from '../core/state.js';
import { h } from '../core/utils.js';
import { createEndChatButton } from './end-chat.js';

export function mountChatHeader(root) {
  const menu = h('button', { class: 'ch-menu', type: 'button', text: '☰', title: '对话列表' });
  menu.addEventListener('click', () => store.set({ sidebarOpen: true }));

  const title = h('div', { class: 'ch-title', text: '' });

  root.append(h('div', { class: 'ch' }, menu, title, createEndChatButton()));

  function render() {
    const t = activeThread();
    title.textContent = t ? t.title : '';
  }

  store.on(['threads', 'activeId'], render);
  render();
}
