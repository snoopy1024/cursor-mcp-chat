// 输入框：Enter 发送 / Shift+Enter 换行、粘贴拖拽图片、草稿、快捷语；
// AI 在等你 -> 直接回复；AI 工作中 -> 排队指令（AI 下次检查时取走）
import { store, activeThread } from '../core/state.js';
import { bus } from '../core/bus.js';
import { api } from '../core/api.js';
import { h } from '../core/utils.js';
import { createAttachments } from './image-attachments.js';
import { toast } from './toast.js';

const DRAFT_PREFIX = 'cf_draft_';
const END_TEXT = '好的，本次对话到此结束，谢谢。请不要再调用反馈工具。';
const END_QUEUE_TEXT = '用户希望结束本次对话：请在当前任务做完后收尾，不要再调用反馈工具。';

export function mountComposer(root, ctx) {
  const previews = h('div', { class: 'cp-previews hidden' });
  const ta = h('textarea', { class: 'cp-ta', rows: '1', spellcheck: 'false' });
  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden' });
  const attachBtn = h('button', { class: 'cp-tool', type: 'button', title: '添加图片（也可直接粘贴 / 拖拽）', text: '🖼' });
  const hint = h('div', { class: 'cp-hint' });
  const sendBtn = h('button', { class: 'cp-send', type: 'button', text: '发送' });
  const boxEl = h('div', { class: 'cp-box' }, previews, ta, h('div', { class: 'cp-row' }, attachBtn, hint, sendBtn));

  const chipContinue = h('button', { class: 'cp-chip', type: 'button', text: '继续' });
  const chipEnd = h('button', { class: 'cp-chip', type: 'button', text: '结束对话' });
  const chips = h('div', { class: 'cp-chips' }, chipContinue, chipEnd);
  const dropOverlay = h('div', { class: 'drop-overlay', text: '松开以添加图片' });

  root.append(h('div', { class: 'cp' }, h('div', { class: 'cp-inner' }, chips, boxEl)), fileInput, dropOverlay);

  let busy = false;
  const lastSent = {}; // threadId -> 上一条发送的文字，用 ↑ 召回

  const attachments = createAttachments(previews, () => sync());

  function mode() {
    const t = activeThread();
    if (!t) return 'none';
    return t.status === 'waiting' && t.waitingSessionId ? 'reply' : 'queue';
  }

  function sync() {
    const m = mode();
    const ended = activeThread()?.status === 'ended';
    const hasContent = !!ta.value.trim() || attachments.count() > 0;
    boxEl.classList.toggle('is-queue', m === 'queue');
    ta.disabled = m === 'none';
    attachBtn.disabled = m === 'none';
    chips.classList.toggle('hidden', m === 'none' || (ended && m === 'queue'));
    chipContinue.classList.toggle('hidden', m !== 'reply');
    chipContinue.disabled = busy;
    chipEnd.disabled = busy;
    sendBtn.disabled = busy || m === 'none' || !hasContent;
    sendBtn.textContent = busy ? '发送中…' : m === 'queue' ? '排队' : '发送';
    ta.placeholder =
      m === 'reply'
        ? '回复 AI…'
        : m === 'queue'
          ? ended
            ? '对话已结束：写下的内容会排队，等 AI 下次发起反馈时取走'
            : 'AI 正在工作：写下的指令会排队，AI 下次检查时取走'
          : '请先在左侧选择一个对话';
    hint.textContent =
      m === 'reply' ? 'Enter 发送 · Shift+Enter 换行 · 可粘贴/拖拽图片' : m === 'queue' ? '排队模式 · 暂不支持图片' : '';
  }

  function autosize() {
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
  }

  function saveDraft() {
    const id = store.get('activeId');
    if (!id) return;
    if (ta.value) localStorage.setItem(DRAFT_PREFIX + id, ta.value);
    else localStorage.removeItem(DRAFT_PREFIX + id);
  }

  function loadDraft() {
    const id = store.get('activeId');
    ta.value = id ? localStorage.getItem(DRAFT_PREFIX + id) || '' : '';
    attachments.clear();
    autosize();
    sync();
  }

  async function send(opts = {}) {
    const t = activeThread();
    const m = mode();
    if (!t || m === 'none' || busy) return;

    const text = (opts.text ?? ta.value).trim();
    const images = attachments.list();
    if (!text && !images.length) return;

    if (m === 'reply') {
      busy = true;
      sync();
      lastSent[t.id] = text;
      ctx.sendReply({ threadId: t.id, sessionId: t.waitingSessionId, text, images, end: !!opts.end });
      return; // 等服务端确认后在 reply:ack 里清空
    }

    if (images.length) {
      toast('AI 工作中，排队指令暂不支持图片', 'error');
      return;
    }
    try {
      await api.queue(t.id, text);
      lastSent[t.id] = text;
      if (opts.text === undefined) clearInput();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function clearInput() {
    ta.value = '';
    attachments.clear();
    saveDraft();
    autosize();
    sync();
  }

  bus.on('reply:ack', () => {
    busy = false;
    clearInput();
    ta.focus();
  });
  bus.on('reply:error', (msg) => {
    busy = false;
    sync();
    toast(msg || '发送失败', 'error');
  });

  sendBtn.addEventListener('click', () => send());
  chipContinue.addEventListener('click', () => send({ text: '继续' }));
  chipEnd.addEventListener('click', () => {
    if (!confirm('结束这次对话？AI 会收到“对话结束”的通知。')) return;
    send(mode() === 'reply' ? { text: END_TEXT, end: true } : { text: END_QUEUE_TEXT });
  });

  ta.addEventListener('input', () => {
    autosize();
    saveDraft();
    sync();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      send();
    } else if (e.key === 'ArrowUp' && !ta.value) {
      const prev = lastSent[store.get('activeId')];
      if (prev) {
        e.preventDefault();
        ta.value = prev;
        autosize();
        sync();
      }
    }
  });
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      e.preventDefault();
      attachments.addFiles(files);
    }
  });

  attachBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    attachments.addFiles(fileInput.files);
    fileInput.value = '';
  });

  // 全页拖拽图片
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth++;
    dropOverlay.classList.add('show');
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropOverlay.classList.remove('show');
  });
  document.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault());
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.remove('show');
    if (mode() === 'reply') attachments.addFiles(e.dataTransfer.files);
    else toast('AI 在等你回复时才能添加图片', 'error');
  });

  let prevMode = mode();
  store.on('activeId', () => {
    loadDraft();
    prevMode = mode();
  });
  store.on('threads', () => {
    sync();
    const now = mode();
    // AI 刚开始等你：自动聚焦输入框，直接开打
    if (prevMode !== 'reply' && now === 'reply' && document.hasFocus()) ta.focus();
    prevMode = now;
  });
  loadDraft();
}
