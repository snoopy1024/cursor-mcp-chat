// 左侧对话列表：搜索、运行状态（转圈 / 绿点 / 灰色）、未读标记、删除、声音开关、连接状态
import { store } from '../core/state.js';
import { presence } from '../core/thread-state.js';
import { h, fmtRelative } from '../core/utils.js';

export function mountThreadList(root, ctx) {
  const search = h('input', { type: 'search', placeholder: '搜索对话…', autocomplete: 'off' });
  search.addEventListener('input', () => store.set({ search: search.value.trim().toLowerCase() }));

  const list = h('div', { class: 'tl-list' });
  const conn = h('span', { class: 'tl-conn' }, h('i'), h('span'));
  const sound = h('button', { type: 'button', title: '新消息提示音' });
  sound.addEventListener('click', () => ctx.setSound(!store.get('soundOn')));

  root.append(
    h('div', { class: 'tl-head' }, h('div', { class: 'tl-logo', text: 'F' }), h('div', { class: 'tl-name', text: 'Cursor Feedback' })),
    h('div', { class: 'tl-search' }, search),
    list,
    h('div', { class: 'tl-foot' }, conn, sound, h('a', { href: '/legacy/', title: '回到旧版页面', text: '旧版' }))
  );

  function isUnread(t) {
    const seen = store.get('seen')[t.id] || 0;
    return t.lastAiAt > seen && !(t.id === store.get('activeId') && document.hasFocus());
  }

  function renderList() {
    const q = store.get('search');
    const activeId = store.get('activeId');
    const threads = store
      .get('threads')
      .filter((t) => !q || t.title.toLowerCase().includes(q) || (t.preview || '').toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt);

    list.replaceChildren();
    if (!threads.length) {
      list.append(
        h('div', {
          class: 'tl-empty',
          text: q ? '没有匹配的对话' : '还没有对话。\n等 Cursor 里的 AI 调用 collect_feedback，它的汇报就会出现在这里。',
          style: 'white-space:pre-line',
        })
      );
      return;
    }

    for (const t of threads) {
      const del = h('button', { class: 'tl-del', type: 'button', title: '删除对话', text: '×' });
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm(`删除对话「${t.title}」？聊天记录和图片都会被清除。`)) ctx.deleteThread(t.id);
      });
      const state = presence(t);
      const indicator = state === 'running' ? h('span', { class: 'tl-spin', title: 'AI 正在运行' }) : state === 'result' ? h('span', { class: 'tl-done', title: '已有结果，等你回复' }) : null;
      const item = h(
        'div',
        { class: `tl-item ${state}${t.id === activeId ? ' active' : ''}`, dataset: { id: t.id } },
        h('div', { class: 'tl-row' }, h('div', { class: 'tl-title', text: t.title }), indicator),
        h(
          'div',
          { class: 'tl-row tl-sub' },
          h('div', { class: 'tl-preview', text: t.preview || '（暂无消息）' }),
          h('div', { class: 'tl-meta' }, h('span', { class: 'tl-time', text: fmtRelative(t.updatedAt) }), isUnread(t) ? h('span', { class: 'tl-badge' }) : null, del)
        )
      );
      item.addEventListener('click', () => ctx.selectThread(t.id));
      list.append(item);
    }
  }

  function renderFooter() {
    const on = store.get('connected');
    conn.classList.toggle('off', !on);
    conn.lastChild.textContent = on ? '已连接' : '连接中断，重连中…';
    sound.textContent = store.get('soundOn') ? '🔔 提示音开' : '🔕 提示音关';
  }

  store.on(['threads', 'activeId', 'search', 'seen'], renderList);
  store.on(['connected', 'soundOn'], renderFooter);
  window.addEventListener('focus', renderList);
  setInterval(renderList, 60000); // 刷新“x 分钟前”
  renderList();
  renderFooter();
}
