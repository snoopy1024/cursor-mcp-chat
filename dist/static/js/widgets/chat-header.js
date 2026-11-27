// 顶部：标题 + 状态胶囊（等你回复 · 剩余 mm:ss / 已结束）+ 掉线横幅
// “AI 工作中”不在这里显示：它挪到了消息流末尾（见 chat-tail.js）
import { store, activeThread } from '../core/state.js';
import { h, fmtCountdown } from '../core/utils.js';

const LABEL = { waiting: '等你回复', ended: '已结束' };

export function mountChatHeader(root) {
  const menu = h('button', { class: 'ch-menu', type: 'button', text: '☰', title: '对话列表' });
  menu.addEventListener('click', () => store.set({ sidebarOpen: true }));

  const title = h('div', { class: 'ch-title', text: '' });
  const chip = h('span', { class: 'chip hidden' }, h('i'), h('span'));
  const banner = h('div', { class: 'banner hidden', text: '与服务断开连接，正在自动重连…（不会丢失已保存的对话）' });

  root.append(h('div', { class: 'ch' }, menu, title, chip), banner);

  function chipText(t) {
    const label = LABEL[t.status];
    // 等你回复：显示还剩多久会被结束（服务端按这个对话单独计时）
    if (t.status === 'waiting' && t.deadlineAt) return `${label} · 剩余 ${fmtCountdown(t.deadlineAt - Date.now())}`;
    return label;
  }

  function render() {
    const t = activeThread();
    title.textContent = t ? t.title : '';
    banner.classList.toggle('hidden', store.get('connected'));
    if (!t || !LABEL[t.status]) {
      chip.classList.add('hidden');
      return;
    }
    chip.classList.remove('hidden');
    chip.className = `chip ${t.status}`;
    chip.lastChild.textContent = chipText(t);
  }

  store.on(['threads', 'activeId', 'connected'], render);
  setInterval(() => {
    const t = activeThread();
    if (t && t.status === 'waiting' && t.deadlineAt) render(); // 倒计时每秒走一格
  }, 1000);
  render();
}
