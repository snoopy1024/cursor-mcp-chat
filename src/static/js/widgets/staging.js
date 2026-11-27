// 待发送区：输入框上方的一排卡片。
// 写好但还没发出去的指令（文字 + 图片）放在这里：点文字可以改，缩略图点开看大图、点 × 删掉，
// ✕ 删整张卡片，最右边的 ↑ 才真正发出。
import { store, activeThread } from '../core/state.js';
import { staged } from '../core/staged.js';
import { joinPaths, splitPaths } from '../core/path-refs.js';
import { h } from '../core/utils.js';
import { openLightbox } from './lightbox.js';
import { renderPathChips } from './path-chip.js';

const SEND_TITLE = {
  reply: '作为回复发给 AI',
  queue: '发出去：AI 调用下一个工具时就会收到',
  offline: '对话已停止：请回到 Cursor 发一条消息，AI 重新汇报后再发',
  none: '当前对话不能发送',
};

/**
 * @param root     挂载容器
 * @param opts.onSend(item)  点 ↑ 时调用（发送逻辑在输入框里）
 * @param opts.getMode()     当前发送方式：'reply' | 'queue' | 'offline' | 'none'
 * @param opts.isBusy(id)    这张卡片是否正在发送中
 * @returns { render }       输入框状态变化后，让待发送区跟着刷新
 */
export function mountStaging(root, { onSend, getMode, isBusy }) {
  let editingId = null;
  let editingDraft = null; // 编辑中删图会重绘卡片，先把打到一半的字记下来

  // force=false 是“被动刷新”（比如对话状态更新）：正在编辑时不打断，免得丢掉打到一半的字
  function render(force = false) {
    if (editingId && !force) return;
    const t = activeThread();
    const items = t ? staged.list(t.id) : [];
    if (editingId && !items.some((it) => it.id === editingId)) editingId = null;

    root.classList.toggle('hidden', !items.length);
    if (!items.length) return root.replaceChildren();

    const mode = getMode();
    root.replaceChildren(
      h('div', { class: 'stg-head', text: `待发送 · ${items.length}` }),
      ...items.map((item) => (item.id === editingId ? editor(t.id, item) : card(t.id, item, mode))),
    );
  }

  const startEdit = (id) => {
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
    const text = parts.body
      ? h('div', { class: 'stg-text', title: '点击修改', text: parts.body, onClick: () => startEdit(item.id) })
      : null;
    return h(
      'div',
      { class: `stg-card${busy ? ' is-busy' : ''}` },
      h('div', { class: 'stg-main' }, thumbs(threadId, item), pathChips(threadId, item, parts), text),
      h(
        'div',
        { class: 'stg-actions' },
        iconBtn('✎', '修改文字', () => startEdit(item.id)),
        iconBtn('✕', '删除这张卡片', () => staged.remove(threadId, item.id), 'danger'),
        send,
      ),
    );
  }

  function editor(threadId, item) {
    const ta = h('textarea', { class: 'stg-edit', rows: '1', spellcheck: 'false', placeholder: '写点文字（可以留空，只发图片或路径）' });
    const parts = splitPaths(item.text); // 编辑的只是正文，路径段原样保留
    ta.value = editingDraft ?? parts.body;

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
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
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
    editingId = null;
    editingDraft = null;
    render(true);
  });
  store.on('threads', (threads) => {
    if (threads.length) staged.prune(threads.map((t) => t.id)); // 列表还没加载出来时（空）不能清
    render();
  });

  render(true);
  return { render: () => render() };
}
