// 顶部：标题 + 状态胶囊（等你回复 · 剩余 mm:ss / AI 已停止 / 已结束）+ 掉线横幅
// “AI 工作中”不在这里显示：它挪到了消息流末尾（见 chat-tail.js）
import { store, activeThread } from '../core/state.js';
import { h, fmtCountdown } from '../core/utils.js';
import { offlineReason } from '../core/thread-state.js';

const LABEL = { waiting: '等你回复', ended: '已结束', stopped: 'AI 已停止' };

/** 胶囊的样式 key：还挂着“等你回复”但 AI 已经不在等了，要显示成灰色的“AI 已停止” */
const chipKey = (t) => (offlineReason(t) === 'stopped' ? 'stopped' : t.status);

export function mountChatHeader(root) {
  const menu = h('button', { class: 'ch-menu', type: 'button', text: '☰', title: '对话列表' });
  menu.addEventListener('click', () => store.set({ sidebarOpen: true }));

  const title = h('div', { class: 'ch-title', text: '' });
  const chip = h('span', { class: 'chip hidden' }, h('i'), h('span'));
  const banner = h('div', { class: 'banner hidden', text: '与服务断开连接，正在自动重连…（不会丢失已保存的对话）' });

  root.append(h('div', { class: 'ch' }, menu, title, chip), banner);

  function chipText(t) {
    const key = chipKey(t);
    const label = LABEL[key];
    // 等你回复：显示还剩多久会被结束（服务端按这个对话单独计时）
    if (key === 'waiting' && t.deadlineAt) return `${label} · 剩余 ${fmtCountdown(t.deadlineAt - Date.now())}`;
    return label;
  }

  function render() {
    const t = activeThread();
    title.textContent = t ? t.title : '';
    banner.classList.toggle('hidden', store.get('connected'));
    if (!t || !LABEL[chipKey(t)]) {
      chip.classList.add('hidden');
      return;
    }
    chip.classList.remove('hidden');
    chip.className = `chip ${chipKey(t)}`;
    chip.lastChild.textContent = chipText(t);
  }

  store.on(['threads', 'activeId', 'connected'], render);
  setInterval(() => {
    const t = activeThread();
    if (t && chipKey(t) === 'waiting' && t.deadlineAt) render(); // 倒计时每秒走一格
  }, 1000);
  render();
}
