// 排队区：输入框上方的一排卡片。
// AI 工作期间写好的指令（文字 + 图片）先在这里排队：AI 下次汇报时会自动合并成一条回复发出（见 auto-send.js）；
// 点文字就能改（没有文字的卡片点“添加文字…”），缩略图点开看大图、点 × 删掉，✕ 删整张卡片，最右边的 ↑ 是「立即发给 AI」，不等汇报。
import { store, activeThread } from '../core/state.js';
import { staged } from '../core/staged.js';
import { joinPaths, splitPaths } from '../core/path-refs.js';
import { h } from '../core/utils.js';
import { openLightbox } from './lightbox.js';
import { renderPathChips } from './path-chip.js';

const SEND_TITLE = {
  reply: '作为回复发给 AI',
  queue: '立即发送：Cursor 调用下一个工具时就会收到（不点的话，执行完后自动发送）',
  offline: '对话已停止：请回到 Cursor 发一条消息，AI 重新汇报后再发',
  none: '当前对话不能发送',
};

// 标题后面的括号：什么时候会自动发出。AI 在等你回复时留在这里的卡片是没发出去放回来的，不会再自动发，所以不加括号
const AUTO_NOTE = { queue: '（Cursor 执行完后自动发送）', offline: '（对话恢复后自动发送）' };
const headText = (count, mode) => `排队 · ${count} 条${AUTO_NOTE[mode] || ''}`;

/**
 * @param root     挂载容器
 * @param opts.onSend(item)  点 ↑（立即发出）时调用（发送逻辑在输入框里）
 * @param opts.getMode()     当前发送方式：'reply' | 'queue' | 'offline' | 'none'
 * @param opts.isBusy(id)    这张卡片是否正在发送中
 * @returns { render, isEditing }  render：输入框状态变化后，让排队区跟着刷新；isEditing(id)：这张卡片正在编辑（自动发送要绕开它）
 */
export function mountStaging(root, { onSend, getMode, isBusy }) {
  let editingId = null;
  let editingDraft = null; // 编辑中删图会重绘卡片，先把打到一半的字记下来
  let live = null; // 现在画在页面上的编辑框：{ id, ta, keep }（keep：把打到一半的字存进卡片）

  // force=false 是“被动刷新”（比如对话状态更新）：正在编辑时不打断，免得丢掉打到一半的字
  function render(force = false) {
    if (editingId && !force) return;
    // 强制重绘会把编辑框重建一遍（别的标签页改了排队区、编辑中删了一张图…）：
    // 打到一半的字、光标、焦点都带到新的编辑框里。焦点不在编辑框上就不抢（用户可能已经去输入框里打字了）
    const same = !!live && live.id === editingId && live.ta.isConnected;
    const carry = same ? { focus: document.activeElement === live.ta, from: live.ta.selectionStart, to: live.ta.selectionEnd } : null;
    if (same) editingDraft = live.ta.value;
    live = null;

    const t = activeThread();
    const items = t ? staged.list(t.id) : [];
    if (editingId && !items.some((it) => it.id === editingId)) editingId = null;

    root.classList.toggle('hidden', !items.length);
    if (!items.length) return root.replaceChildren();

    const mode = getMode();
    root.replaceChildren(
      h('div', { class: 'stg-head', text: headText(items.length, mode) }),
      ...items.map((item) => (item.id === editingId ? editor(t.id, item, carry) : card(t.id, item, mode))),
    );
  }

  // 编辑被打断（切走了对话 / 点开了另一张卡片来改）：不是用户按了 Esc 放弃，打到一半的字先存进卡片，别丢。
  // 没改动、或者改完会把整张卡片清空的不存——离开不等于删除（要删请点 ✕）
  function leaveEdit() {
    const cur = live;
    editingId = null;
    editingDraft = null;
    live = null;
    if (cur?.ta.isConnected) cur.keep();
  }

  const startEdit = (id) => {
    if (editingId) leaveEdit();
    editingId = id;
    editingDraft = null;
    render(true);
  };

  function iconBtn(text, title, onClick, extra = '') {
    return h('button', { class: `stg-ic ${extra}`.trim(), type: 'button', title, text, onClick });
  }

  // 缩略图一排：点图看大图，点右上角 × 只删这一张
  function thumbs(threadId, item, beforeRemove) {
    if (!item.images.length) return null;
    return h(
      'div',
      { class: 'stg-imgs' },
      item.images.map((img) =>
        h(
          'div',
          { class: 'stg-thumb' },
          h('img', { src: img.url, alt: img.name, title: '点击查看大图', onClick: () => openLightbox(img.url) }),
          h('button', {
            class: 'stg-thumb-x',
            type: 'button',
            title: '移除这张图片',
            text: '×',
            onClick: (e) => {
              e.stopPropagation();
              beforeRemove?.();
              staged.removeImage(threadId, item.id, img.file);
            },
          }),
        ),
      ),
    );
  }

  // 文字末尾的“附带路径”段画成卡片，点 × 只删这一个路径（正文不动）
  function pathChips(threadId, item, { body, refs }, beforeRemove) {
    if (!refs.length) return null;
    const strip = h('div', { class: 'pchips stg-paths' });
    renderPathChips(strip, refs, {
      onRemove: (ref) => {
        beforeRemove?.();
        staged.update(threadId, item.id, { text: joinPaths(body, refs.filter((r) => r.path !== ref.path)) });
      },
    });
    return strip;
  }

  function card(threadId, item, mode) {
    const busy = isBusy(item.id);
    const parts = splitPaths(item.text);
    const send = h('button', {
      class: 'stg-send',
      type: 'button',
      title: SEND_TITLE[mode] || SEND_TITLE.none,
      text: '↑',
      disabled: busy || mode === 'none' || mode === 'offline',
      onClick: () => onSend(item),
    });
    // 点文字就是修改。只有图片 / 路径的卡片没有文字可点，放一行淡淡的“添加文字…”当入口
    const text = h('div', {
      class: `stg-text${parts.body ? '' : ' is-empty'}`,
      title: parts.body ? '点击修改' : '点击添加文字',
      text: parts.body || '添加文字…',
      onClick: () => startEdit(item.id),
    });
    return h(
      'div',
      { class: `stg-card${busy ? ' is-busy' : ''}` },
      h('div', { class: 'stg-main' }, thumbs(threadId, item), pathChips(threadId, item, parts), text),
      h('div', { class: 'stg-actions' }, iconBtn('✕', '删除这张卡片', () => staged.remove(threadId, item.id), 'danger'), send),
    );
  }

  // carry：这是一次重建（不是刚点开编辑）。上一个编辑框有焦点才抢回焦点，光标留在原来的位置
  function editor(threadId, item, carry = null) {
    const ta = h('textarea', { class: 'stg-edit', rows: '1', spellcheck: 'false', placeholder: '写点文字（可以留空，只发图片或路径）' });
    const parts = splitPaths(item.text); // 编辑的只是正文，路径段原样保留
    ta.value = editingDraft ?? parts.body;
    live = {
      id: item.id,
      ta,
      keep: () => {
        const typed = ta.value.trim();
        if (typed === parts.body.trim() || (!typed && !item.images.length && !parts.refs.length)) return;
        staged.update(threadId, item.id, { text: joinPaths(ta.value, parts.refs) });
      },
    };

    const autosize = () => {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
    };
    const finish = (save) => {
      editingId = null;
      editingDraft = null;
      if (save) staged.update(threadId, item.id, { text: joinPaths(ta.value, parts.refs) }); // 文字、图片、路径都没了就等于删除
      render(true);
    };

    ta.addEventListener('input', autosize);
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    requestAnimationFrame(() => {
      autosize();
      if (carry && !carry.focus) return;
      ta.focus();
      const end = ta.value.length;
      ta.setSelectionRange(carry ? Math.min(carry.from, end) : end, carry ? Math.min(carry.to, end) : end);
    });

    return h(
      'div',
      { class: 'stg-card is-editing' },
      h(
        'div',
        { class: 'stg-main' },
        thumbs(threadId, item, () => (editingDraft = ta.value)),
        pathChips(threadId, item, parts, () => (editingDraft = ta.value)),
        ta
      ),
      h('div', { class: 'stg-actions' }, iconBtn('✓', '保存（Enter）', () => finish(true)), iconBtn('↩', '取消（Esc）', () => finish(false))),
    );
  }

  staged.onChange(() => render(true));
  store.on('activeId', () => {
    leaveEdit();
    render(true);
  });
  store.on('threads', (threads) => {
    if (threads.length) staged.prune(threads.map((t) => t.id)); // 列表还没加载出来时（空）不能清
    render();
  });

  render(true);
  return { render: () => render(), isEditing: (id) => editingId === id };
}
