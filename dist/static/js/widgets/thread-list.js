// 侧栏中间的“最近”对话列表（每行见 thread-item.js），占满顶部和底部之间剩下的高度，自己滚动。
// 侧栏整体（顶部 logo + 额度、中间列表、底部设置）由 sidebar.js 拼装。
import { store } from '../core/state.js';
import { presence } from '../core/thread-state.js';
import { h } from '../core/utils.js';
import { buildThreadItem, updateCountdown } from './thread-item.js';
import { closeMenu } from './thread-menu.js';

export function mountThreadList(root, ctx) {
  const list = h('div', { class: 'tl-list' });
  root.append(list);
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

  store.on(['threads', 'activeId', 'seen'], renderList);
  window.addEventListener('focus', renderList);
  setInterval(renderList, 60000); // 工作中超过 30 分钟没动静会变灰：定时刷新一下
  // 倒计时每秒走一格：只改文字，不重绘整个列表
  setInterval(() => list.querySelectorAll('.tl-time').forEach(updateCountdown), 1000);
  renderList();
}
