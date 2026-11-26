// 消息流：按日期分隔、自动滚动、“新消息 ↓”提示
import { store } from '../core/state.js';
import { bus } from '../core/bus.js';
import { h, fmtDay, dayKey } from '../core/utils.js';
import { createMessageEl } from './message-bubble.js';

const NEAR_BOTTOM_PX = 140;

export function mountMessageList(root) {
  const inner = h('div', { class: 'ml-inner' });
  const scroller = h('div', { class: 'ml-scroll' }, inner);
  const pill = h('button', { class: 'jump-bottom hidden', type: 'button', text: '↓ 新消息' });
  root.append(scroller, pill);

  const els = new Map(); // messageId -> element
  let lastTs = 0;

  const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
  const scrollToBottom = (smooth) => {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    pill.classList.add('hidden');
  };
  // 一条消息比屏幕还高时，让读者从它的开头读起，而不是直接跳到末尾
  const reveal = (el, smooth) => {
    const tall = el.offsetHeight > scroller.clientHeight - 60;
    if (!tall) return scrollToBottom(smooth);
    scroller.scrollTo({ top: Math.max(0, el.offsetTop - 14), behavior: smooth ? 'smooth' : 'auto' });
    pill.classList.add('hidden');
  };
  pill.addEventListener('click', () => scrollToBottom(true));
  scroller.addEventListener('scroll', () => {
    if (nearBottom()) pill.classList.add('hidden');
  });

  function showEmpty(title, hint) {
    inner.replaceChildren(h('div', { class: 'ml-empty' }, h('div', {}, h('b', { text: title }), hint)));
    els.clear();
    lastTs = 0;
  }

  function append(m) {
    if (!lastTs || dayKey(lastTs) !== dayKey(m.ts)) {
      inner.append(h('div', { class: 'day-sep', text: fmtDay(m.ts) }));
    }
    lastTs = m.ts;
    const el = createMessageEl(m);
    els.set(m.id, el);
    inner.append(el);
  }

  function renderAll() {
    const id = store.get('activeId');
    if (!id) return showEmpty('Cursor Feedback', '选择左侧的对话，或等待 AI 发来新的汇报。');
    const list = store.get('messages')[id];
    if (!list) return showEmpty('加载中…', '');
    if (!list.length) return showEmpty('还没有消息', '');

    inner.replaceChildren();
    els.clear();
    lastTs = 0;
    list.forEach(append);
    const last = list[list.length - 1];
    // 最后一条是 AI 汇报（正在等你读）：从它的开头显示；否则直接到底部
    if (last.role === 'ai') reveal(els.get(last.id), false);
    else scrollToBottom(false);
  }

  bus.on('messages:reset', renderAll);
  store.on('activeId', renderAll);

  bus.on('message:new', ({ threadId, message }) => {
    if (threadId !== store.get('activeId')) return;
    if (inner.querySelector('.ml-empty')) return renderAll();
    const stick = nearBottom() || message.role === 'user';
    append(message);
    if (message.role === 'ai' && stick) reveal(els.get(message.id), true);
    else if (stick) scrollToBottom(true);
    else if (message.role === 'ai') pill.classList.remove('hidden');
  });

  bus.on('message:update', ({ threadId, message }) => {
    if (threadId !== store.get('activeId')) return;
    const old = els.get(message.id);
    if (!old) return;
    const stick = nearBottom();
    const next = createMessageEl(message);
    old.replaceWith(next);
    els.set(message.id, next);
    if (stick) scrollToBottom(false);
  });

  renderAll();
}
