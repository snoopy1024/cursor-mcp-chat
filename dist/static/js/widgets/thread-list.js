// 左侧对话列表（ChatGPT 风格）：顶部 logo + FeedBack + 连接状态，搜索，
// “最近”列表（标题 + 右侧运行状态：转圈 / 绿点 / 灰色），底部声音开关
import { store } from '../core/state.js';
import { presence } from '../core/thread-state.js';
import { icon } from '../core/icons.js';
import { h } from '../core/utils.js';

export function mountThreadList(root, ctx) {
  const search = h('input', { type: 'search', placeholder: '搜索对话', autocomplete: 'off', 'aria-label': '搜索对话' });
  search.addEventListener('input', () => store.set({ search: search.value.trim().toLowerCase() }));

  const list = h('div', { class: 'tl-list' });
  const conn = h('span', { class: 'tl-conn' }, h('i'), h('span'));
  const sound = h('button', { type: 'button', class: 'tl-sound' });
  sound.addEventListener('click', () => ctx.setSound(!store.get('soundOn')));

  root.append(
    h('div', { class: 'tl-head' }, h('span', { class: 'tl-logo', 'aria-hidden': 'true' }), h('div', { class: 'tl-name', text: 'FeedBack' }), conn),
    h('label', { class: 'tl-search' }, icon('search', 17), search),
    list,
    h('div', { class: 'tl-foot' }, sound, h('a', { href: '/legacy/', title: '回到旧版页面', text: '旧版' }))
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

    list.append(h('div', { class: 'tl-section', text: q ? '搜索结果' : '最近' }));
    for (const t of threads) {
      const del = h('button', { class: 'tl-del', type: 'button', title: '删除对话', 'aria-label': '删除对话', text: '×' });
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm(`删除对话「${t.title}」？聊天记录和图片都会被清除。`)) ctx.deleteThread(t.id);
      });
      const state = presence(t);
      const indicator = state === 'running' ? h('span', { class: 'tl-spin', title: 'AI 正在运行' }) : state === 'result' ? h('span', { class: 'tl-done', title: '已有结果，等你回复' }) : null;
      const item = h(
        'div',
        { class: `tl-item ${state}${t.id === activeId ? ' active' : ''}`, dataset: { id: t.id }, title: t.preview || t.title },
        h('div', { class: 'tl-title', text: t.title }),
        isUnread(t) ? h('span', { class: 'tl-badge', title: '有新汇报' }) : null,
        h('span', { class: 'tl-state' }, indicator),
        del
      );
      item.addEventListener('click', () => ctx.selectThread(t.id));
      list.append(item);
    }
  }

  function renderFooter() {
    const on = store.get('connected');
    conn.classList.toggle('off', !on);
    conn.title = on ? '已连接到服务' : '连接中断，正在重连…';
    conn.lastChild.textContent = on ? '已连接' : '重连中…';
    const soundOn = store.get('soundOn');
    sound.replaceChildren(icon(soundOn ? 'bell' : 'bellOff', 16), h('span', { text: soundOn ? '提示音开' : '提示音关' }));
    sound.title = '新消息提示音';
  }

  store.on(['threads', 'activeId', 'search', 'seen'], renderList);
  store.on(['connected', 'soundOn'], renderFooter);
  window.addEventListener('focus', renderList);
  setInterval(renderList, 60000); // 工作中超过 30 分钟没动静会变灰：定时刷新一下
  renderList();
  renderFooter();
}
