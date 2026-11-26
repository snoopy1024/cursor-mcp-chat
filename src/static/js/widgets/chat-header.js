// 顶部：标题 + 状态胶囊（等你回复 / AI 工作中 mm:ss / 已结束）+ 掉线横幅
import { store, activeThread } from '../core/state.js';
import { h, fmtDuration } from '../core/utils.js';

export function mountChatHeader(root) {
  const menu = h('button', { class: 'ch-menu', type: 'button', text: '☰', title: '对话列表' });
  menu.addEventListener('click', () => store.set({ sidebarOpen: true }));

  const title = h('div', { class: 'ch-title', text: '' });
  const chip = h('span', { class: 'chip hidden' }, h('i'), h('span'));
  const banner = h('div', { class: 'banner hidden', text: '与服务断开连接，正在自动重连…（不会丢失已保存的对话）' });

  root.append(h('div', { class: 'ch' }, menu, title, chip), banner);

  function render() {
    const t = activeThread();
    title.textContent = t ? t.title : '';
    banner.classList.toggle('hidden', store.get('connected'));
    if (!t) {
      chip.classList.add('hidden');
      return;
    }
    chip.classList.remove('hidden');
    chip.className = `chip ${t.status}`;
    const label = { waiting: '等你回复', working: 'AI 工作中', ended: '已结束' }[t.status] || '';
    chip.lastChild.textContent = t.status === 'working' ? `${label} · ${fmtDuration(Date.now() - t.statusSince)}` : label;
  }

  store.on(['threads', 'activeId', 'connected'], render);
  setInterval(() => {
    if (activeThread()?.status === 'working') render(); // 只有“工作中”需要秒级刷新
  }, 1000);
  render();
}
