// 消息流：按日期分隔、自动滚动、“新消息 ↓”提示；末尾挂着“发送中 / AI 执行中”（见 chat-tail.js）
import { store } from '../core/state.js';
import { bus } from '../core/bus.js';
import { reportElapsed } from '../core/turn.js';
import { isHiddenMessage } from '../core/message-visibility.js';
import { h, fmtDay, dayKey } from '../core/utils.js';
import { createMessageEl } from './message-bubble.js';
import { mountChatTail } from './chat-tail.js';

const NEAR_BOTTOM_PX = 140;

export function mountMessageList(root) {
  const inner = h('div', { class: 'ml-inner' });
  const tail = h('div', { class: 'ml-tail' });
  const scroller = h('div', { class: 'ml-scroll' }, inner, tail);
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
  // 图片是异步加载的，加载完才撑高：刚出现的几秒内，加载完再贴一次底，别让最新内容被挤到屏幕外
  const followImages = (el) => {
    const until = Date.now() + 3000;
    el.querySelectorAll('img').forEach((img) => {
      if (!img.complete) img.addEventListener('load', () => Date.now() < until && scrollToBottom(false), { once: true });
    });
  };
  // 末尾内容变化（发送中气泡、AI 执行中提示出现/消失）：原本就在底部的话，跟着滚到底，别被挤到屏幕外
  const keepBottom = (change, force = false) => {
    const stick = force || nearBottom();
    change();
    if (!stick) return;
    scrollToBottom(true);
    followImages(tail);
  };
  mountChatTail(tail, keepBottom);

  pill.addEventListener('click', () => scrollToBottom(true));
  scroller.addEventListener('scroll', () => {
    if (nearBottom()) pill.classList.add('hidden');
  });

  const elapsedOf = (threadId, message) => {
    const list = store.get('messages')[threadId] || [];
    return reportElapsed(list, list.findIndex((x) => x.id === message.id));
  };

  function showEmpty(title, hint) {
    inner.replaceChildren(h('div', { class: 'ml-empty' }, h('div', {}, h('b', { text: title }), hint)));
    els.clear();
    lastTs = 0;
  }

  // elapsedMs：AI 汇报这一轮用了多久，显示在汇报顶部
  function append(m, elapsedMs) {
    if (!lastTs || dayKey(lastTs) !== dayKey(m.ts)) {
      inner.append(h('div', { class: 'day-sep', text: fmtDay(m.ts) }));
    }
    lastTs = m.ts;
    const el = createMessageEl(m, { elapsedMs });
    els.set(m.id, el);
    inner.append(el);
  }

  function renderAll() {
    const id = store.get('activeId');
    if (!id) return showEmpty('MCP-CHAT', '选择左侧的对话，或等待 AI 发来新的汇报。');
    const list = store.get('messages')[id];
    if (!list) {
      const failed = store.get('messageErrors')[id];
      return failed ? showEmpty('没能加载这个对话', failed) : showEmpty('加载中…', '');
    }
    if (!list.length) return showEmpty('还没有消息', '');

    inner.replaceChildren();
    els.clear();
    lastTs = 0;
    list.forEach((m, i) => {
      if (!isHiddenMessage(m)) append(m, reportElapsed(list, i)); // 下标按完整列表算：被隐藏的消息不影响“用时”
    });
    const last = list[list.length - 1];
    // 最后一条是 AI 汇报（正在等你读）：从它的开头显示；否则直接到底部
    if (last.role === 'ai' && els.has(last.id)) reveal(els.get(last.id), false);
    else scrollToBottom(false);
  }

  bus.on('messages:reset', renderAll);
  store.on('activeId', renderAll);

  bus.on('message:new', ({ threadId, message }) => {
    if (threadId !== store.get('activeId')) return;
    if (isHiddenMessage(message)) return;
    if (inner.querySelector('.ml-empty')) return renderAll();
    const stick = nearBottom() || message.role === 'user';
    append(message, elapsedOf(threadId, message));
    if (message.role === 'ai' && stick) reveal(els.get(message.id), true);
    else if (stick) {
      scrollToBottom(true);
      followImages(els.get(message.id));
    } else if (message.role === 'ai') pill.classList.remove('hidden');
  });

  bus.on('message:update', ({ threadId, message }) => {
    if (threadId !== store.get('activeId')) return;
    const old = els.get(message.id);
    if (!old) return;
    if (isHiddenMessage(message)) {
      // 刚被撤回：气泡直接消失
      old.remove();
      els.delete(message.id);
      return;
    }
    const stick = nearBottom();
    const next = createMessageEl(message, { elapsedMs: elapsedOf(threadId, message) });
    old.replaceWith(next);
    els.set(message.id, next);
    if (stick) scrollToBottom(false);
  });

  renderAll();
}
