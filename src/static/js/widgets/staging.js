// 待发送区：输入框上方的一排卡片。
// 写好但还没发出去的指令放在这里：点文字可以改，✕ 删掉，最右边的 ↑ 才真正发出。
import { store, activeThread } from '../core/state.js';
import { staged } from '../core/staged.js';
import { h } from '../core/utils.js';

const SEND_TITLE = {
  reply: '作为回复发给 AI',
  queue: '发出去：AI 调用下一个工具时就会收到',
  none: '当前对话不能发送',
};

/**
 * @param root     挂载容器
 * @param opts.onSend(item)  点 ↑ 时调用（发送逻辑在输入框里）
 * @param opts.getMode()     当前发送方式：'reply' | 'queue' | 'none'
 * @param opts.isBusy(id)    这张卡片是否正在发送中
 * @returns { render }       输入框状态变化后，让待发送区跟着刷新
 */
export function mountStaging(root, { onSend, getMode, isBusy }) {
  let editingId = null;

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
    render(true);
  };

  function iconBtn(text, title, onClick, extra = '') {
    return h('button', { class: `stg-ic ${extra}`.trim(), type: 'button', title, text, onClick });
  }

  function card(threadId, item, mode) {
    const busy = isBusy(item.id);
    const text = h('div', { class: 'stg-text', title: '点击修改', text: item.text, onClick: () => startEdit(item.id) });
    const send = h('button', {
      class: 'stg-send',
      type: 'button',
      title: SEND_TITLE[mode] || SEND_TITLE.none,
      text: '↑',
      disabled: busy || mode === 'none',
      onClick: () => onSend(item),
    });
    return h(
      'div',
      { class: `stg-card${busy ? ' is-busy' : ''}` },
      text,
      h(
        'div',
        { class: 'stg-actions' },
        iconBtn('✎', '修改', () => startEdit(item.id)),
        iconBtn('✕', '删除', () => staged.remove(threadId, item.id), 'danger'),
        send,
      ),
    );
  }

  function editor(threadId, item) {
    const ta = h('textarea', { class: 'stg-edit', rows: '1', spellcheck: 'false' });
    ta.value = item.text;

    const autosize = () => {
      ta.style.height = 'auto';
      ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
    };
    const finish = (save) => {
      editingId = null;
      if (save) staged.update(threadId, item.id, ta.value); // 清空文字等于删除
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
      ta,
      h('div', { class: 'stg-actions' }, iconBtn('✓', '保存（Enter）', () => finish(true)), iconBtn('↩', '取消（Esc）', () => finish(false))),
    );
  }

  staged.onChange(() => render(true));
  store.on('activeId', () => {
    editingId = null;
    render(true);
  });
  store.on('threads', () => render());

  render(true);
  return { render: () => render() };
}
