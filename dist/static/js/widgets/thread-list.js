// 左侧对话列表（ChatGPT 风格）：顶部 logo + FeedBack + 连接状态，
// “最近”列表（每行见 thread-item.js），底部「标签页通知」开关
import { store } from '../core/state.js';
import { presence } from '../core/thread-state.js';
import { icon } from '../core/icons.js';
import { h } from '../core/utils.js';
import { buildThreadItem, updateCountdown } from './thread-item.js';
import { closeMenu } from './thread-menu.js';

export function mountThreadList(root, ctx) {
  const list = h('div', { class: 'tl-list' });
  const conn = h('span', { class: 'tl-conn' }, h('i'), h('span'));
  const sound = h('button', { type: 'button', class: 'tl-sound' });
  sound.addEventListener('click', () => ctx.setSound(!store.get('soundOn')));

  root.append(
    h('div', { class: 'tl-head' }, h('span', { class: 'tl-logo', 'aria-hidden': 'true' }), h('div', { class: 'tl-name', text: 'FeedBack' }), conn),
    list,
    h('div', { class: 'tl-foot' }, sound, h('a', { href: '/legacy/', title: '回到旧版页面', text: '旧版' }))
  );
  list.addEventListener('scroll', closeMenu, { passive: true });

  let renamingId = null; // 正在就地改名的对话

  function isUnread(t) {
    const seen = store.get('seen')[t.id] || 0;
    return t.lastAiAt > seen && !(t.id === store.get('activeId') && document.hasFocus());
  }

  async function finishRename(t, title) {
    renamingId = null;
    renderList();
    if (title) await ctx.renameThread(t.id, title);
  }

  function renderList() {
    // 改名输入框还开着时不重绘，免得输入到一半被刷掉；改完（保存/取消）会统一刷新
    if (renamingId) return;
    const activeId = store.get('activeId');
    const threads = [...store.get('threads')].sort((a, b) => b.updatedAt - a.updatedAt);

    list.replaceChildren();
    if (!threads.length) {
      list.append(
        h('div', {
          class: 'tl-empty',
          text: '还没有对话。\n等 Cursor 里的 AI 调用 collect_feedback，它的汇报就会出现在这里。',
          style: 'white-space:pre-line',
        })
      );
      return;
    }

    list.append(h('div', { class: 'tl-section', text: '最近' }));
    for (const t of threads) {
      list.append(
        buildThreadItem(t, {
          state: presence(t),
          active: t.id === activeId,
          unread: isUnread(t),
          renaming: false,
          onSelect: () => ctx.selectThread(t.id),
          onRenameStart: () => startRename(t),
          onRenameEnd: () => {},
          onDelete: () => {
            if (confirm(`删除对话「${t.title}」？聊天记录和图片都会被清除。`)) ctx.deleteThread(t.id);
          },
        })
      );
    }
  }

  /** 把这一行换成输入框（只重绘这一行，其他行不动） */
  function startRename(t) {
    const row = list.querySelector(`.tl-item[data-id="${CSS.escape(t.id)}"]`);
    if (!row) return;
    renamingId = t.id;
    const editing = buildThreadItem(t, {
      state: presence(t),
      active: t.id === store.get('activeId'),
      unread: false,
      renaming: true,
      onSelect: () => {},
      onRenameStart: () => {},
      onRenameEnd: (title) => finishRename(t, title),
      onDelete: () => {},
    });
    row.replaceWith(editing);
  }

  function renderFooter() {
    const on = store.get('connected');
    conn.classList.toggle('off', !on);
    conn.title = on ? '已连接到服务' : '连接中断，正在重连…';
    conn.lastChild.textContent = on ? '已连接' : '重连中…';
    const soundOn = store.get('soundOn');
    sound.replaceChildren(icon(soundOn ? 'bell' : 'bellOff', 16), h('span', { text: soundOn ? '标签页通知开' : '标签页通知关' }));
    sound.title = '有对话等你回复时：标签页闪烁 + 提示音响一次（回到这个标签页后停止）';
  }

  store.on(['threads', 'activeId', 'seen'], renderList);
  store.on(['connected', 'soundOn'], renderFooter);
  window.addEventListener('focus', renderList);
  setInterval(renderList, 60000); // 工作中超过 30 分钟没动静会变灰：定时刷新一下
  // 倒计时每秒走一格：只改文字，不重绘整个列表
  setInterval(() => list.querySelectorAll('.tl-time').forEach(updateCountdown), 1000);
  renderList();
  renderFooter();
}
