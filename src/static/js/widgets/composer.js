// 输入框：Enter 发送 / Shift+Enter 换行、粘贴拖拽图片、草稿、快捷语；
// 排版像 ChatGPT：文字在上，下面一行工具栏（左 +，右 发送）；
// AI 在等你 -> 直接回复（placeholder 写“继续回复 AI，57:40 后会自动结束对话”，倒计时随时间走）；
// AI 工作中 -> Enter 先放进上方的“待发送区”，点卡片的 ↑（或 ⌘/Ctrl+Enter）才发出，
//              发出的指令 AI 调用下一个工具时就会收到
// Cursor 那边已经没人在收（对话结束 / 被中止 / 被关闭）-> 发送按钮置灰，提示回 Cursor 发消息；
//              AI 重新来等时自动恢复
// 直接发出的消息会先在聊天里显示“发送中”气泡，服务端确认后变成正式消息，失败则标红并可重试（见 core/outbox.js）
import { store, activeThread } from '../core/state.js';
import { bus } from '../core/bus.js';
import { api } from '../core/api.js';
import { outbox } from '../core/outbox.js';
import { staged } from '../core/staged.js';
import { urlToImageData } from '../core/image-data.js';
import { MAX_IMAGES } from '../core/limits.js';
import { OFFLINE_NOTE, composerMode, composerPlaceholder, offlineReason } from '../core/thread-state.js';
import { icon } from '../core/icons.js';
import { h } from '../core/utils.js';
import { MAX_MESSAGE_CHARS, baseName, fromFileUri, joinPaths, parsePathText, splitPaths } from '../core/path-refs.js';
import { createAttachments } from './image-attachments.js';
import { createPathAttachments } from './path-attachments.js';
import { mountStaging } from './staging.js';
import { openMenu } from './thread-menu.js';
import { toast } from './toast.js';

const DRAFT_PREFIX = 'cf_draft_';
const END_TEXT = '好的，本次对话到此结束，谢谢。请不要再调用反馈工具。';
const END_QUEUE_TEXT = '用户希望结束本次对话：请在当前任务做完后收尾，不要再调用反馈工具。';
const ACK_TIMEOUT_MS = 20000; // 回复发出后这么久还没收到服务端确认，就当发送失败
const NO_CONNECTION = '连接中断，请等待重连后重试';
const OFFLINE_FAIL = 'AI 已不在等你，请回到 Cursor 发一条消息后再重试';
const NO_PATH_HINT = '网页拿不到拖进来的文件的本地路径，没法直接添加。请点 + 选择文件 / 文件夹，或把路径粘贴进输入框';
const canSend = (m) => m === 'reply' || m === 'queue';

export function mountComposer(root, ctx) {
  const previews = h('div', { class: 'cp-previews hidden' });
  const pathsRoot = h('div', { class: 'pchips cp-paths hidden' }); // 文件 / 文件夹路径卡片（见 path-attachments.js）
  const ta = h('textarea', { class: 'cp-ta', rows: '1', spellcheck: 'false' });
  const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden' });
  const attachBtn = h(
    'button',
    { class: 'cp-tool', type: 'button', title: '添加图片、文件或文件夹（图片可直接粘贴 / 拖拽，路径可直接粘贴）', 'aria-label': '添加附件' },
    icon('plus', 20)
  );
  const hint = h('div', { class: 'cp-hint' });
  const offlineNote = h('div', { class: 'cp-offline hidden', role: 'status' });
  const sendBtn = h('button', { class: 'cp-send', type: 'button' }, icon('arrowUp', 18));
  // 文字在上，下面一行工具栏：左边 +，右边发送（像 ChatGPT）
  const boxEl = h('div', { class: 'cp-box' }, pathsRoot, previews, ta, h('div', { class: 'cp-bar' }, attachBtn, sendBtn));

  const chipContinue = h('button', { class: 'cp-chip', type: 'button', text: '继续' });
  const chipEnd = h('button', { class: 'cp-chip', type: 'button', text: '结束对话' });
  const chips = h('div', { class: 'cp-chips' }, chipContinue, chipEnd);
  const dropOverlay = h('div', { class: 'drop-overlay', text: '松开以添加图片' });
  const stagingRoot = h('div', { class: 'stg hidden' });

  root.append(h('div', { class: 'cp' }, h('div', { class: 'cp-inner' }, chips, offlineNote, stagingRoot, boxEl, hint)), fileInput, dropOverlay);

  let busy = false; // 有一条回复正在发给服务端（等确认）
  let uploading = false; // 正在把图片传到服务器（加入待发送区时）
  let ackTimer = 0;
  // 正在等服务端确认的回复：{ outboxId }（直接发的）或 { staged: true, threadId, id }（待发送卡片）
  let inflight = null;
  const queueingIds = new Set(); // 正在排队发出（等服务端返回）的待发送卡片
  const lastSent = {}; // threadId -> 上一条发送的文字，用 ↑ 召回

  const attachments = createAttachments(previews, () => sync());
  const pathRefs = createPathAttachments(pathsRoot, () => sync());
  const stagingUi = mountStaging(stagingRoot, {
    onSend: (item) => deliverStaged(item),
    getMode: () => mode(),
    isBusy: (id) => (inflight?.staged && inflight.id === id) || queueingIds.has(id),
  });

  // none 没选对话 / offline Cursor 那边没人在收 / reply AI 在等你 / queue AI 在工作，先排队
  const modeOf = composerMode;
  const mode = () => modeOf(activeThread());

  // placeholder 里带倒计时（“继续回复 AI，57:40 后会自动结束对话”），等你回复时每秒刷新一次
  function syncPlaceholder() {
    const text = composerPlaceholder(activeThread());
    if (ta.placeholder !== text) ta.placeholder = text;
  }
  setInterval(() => {
    if (mode() === 'reply') syncPlaceholder();
  }, 1000);

  function sync() {
    const m = mode();
    const reason = offlineReason(activeThread());
    const open = canSend(m);
    const hasContent = !!ta.value.trim() || attachments.count() > 0 || pathRefs.count() > 0;
    boxEl.classList.toggle('is-queue', m === 'queue');
    boxEl.classList.toggle('is-offline', m === 'offline');
    ta.disabled = !open;
    attachBtn.disabled = !open;
    chips.classList.toggle('hidden', m !== 'reply');
    chipContinue.disabled = busy;
    chipEnd.disabled = busy;
    offlineNote.classList.toggle('hidden', m !== 'offline');
    if (reason) offlineNote.textContent = OFFLINE_NOTE[reason];
    sendBtn.disabled = busy || uploading || !open || !hasContent;
    const sendLabel =
      m === 'offline'
        ? '对话已停止，请回到 Cursor 发消息'
        : uploading
          ? '上传中…'
          : busy
            ? '发送中…'
            : m === 'queue'
              ? '加入待发送'
              : '发送';
    sendBtn.title = sendLabel;
    sendBtn.setAttribute('aria-label', sendLabel);
    sendBtn.classList.toggle('is-loading', open && (uploading || busy));
    syncPlaceholder();
    const count = attachments.count();
    const imgHint = count ? `图片 ${count}/${MAX_IMAGES}` : `可粘贴/拖拽图片（最多 ${MAX_IMAGES} 张）`;
    hint.textContent =
      m === 'reply'
        ? `Enter 发送 · Shift+Enter 换行 · ${imgHint}`
        : m === 'queue'
          ? `Enter 加入待发送 · ⌘/Ctrl+Enter 直接发出 · ${imgHint}`
          : '';
    stagingUi.render();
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
    pathRefs.switchTo(id); // 路径卡片按对话各存一份，切回来还在
    autosize();
    sync();
  }

  // 直接发出：先在聊天里放一个“发送中”气泡并清空输入框，再真正发送；
  // 成功 -> 服务端推回正式消息，气泡自动消失；失败 -> 气泡标红，点「重试」再发
  // opts.text：快捷语（继续/结束）只发这句话，不带输入框里的内容，也不动输入框
  function send(opts = {}) {
    const t = activeThread();
    if (!t || !canSend(mode()) || busy || uploading) return;

    const own = opts.text === undefined;
    const body = (opts.text ?? ta.value).trim();
    const images = own ? attachments.list() : [];
    const paths = own ? pathRefs.list() : [];
    if (!body && !images.length && !paths.length) return;
    const text = joinPaths(body, paths); // 路径作为文字附在末尾，AI 自己去读
    if (paths.length && text.length > MAX_MESSAGE_CHARS) return toast(`文字加路径超过 ${MAX_MESSAGE_CHARS} 字了，请精简一下`, 'error');

    const job = { threadId: t.id, text, images, end: !!opts.end };
    const item = outbox.add(t.id, {
      text,
      images: images.map(({ name, data }) => ({ name, url: data })),
      retry: () => deliver(job),
    });
    job.id = item.id;
    lastSent[t.id] = body;
    if (own) clearInput();
    deliver(job);
  }

  async function deliver(job) {
    const t = store.get('threads').find((x) => x.id === job.threadId);
    if (!t) return outbox.fail(job.id, '对话已不存在');
    // 重试时对话可能已经停了：别再发给没人收的对话
    if (modeOf(t) === 'offline') return outbox.fail(job.id, OFFLINE_FAIL);
    outbox.sending(job.id);

    // AI 在等你：走 websocket，等服务端确认
    if (modeOf(t) === 'reply') {
      if (busy) return outbox.fail(job.id, '上一条还在发送，请稍后重试');
      busy = true;
      inflight = { outboxId: job.id };
      sync();
      const sent = ctx.sendReply({ threadId: t.id, sessionId: t.waitingSessionId, text: job.text, images: job.images, end: job.end });
      if (!sent) return onReplyError(NO_CONNECTION);
      armAckTimer();
      return;
    }

    // AI 工作中：先把图片传到服务器，再作为排队指令发出
    try {
      if (job.images.length && !job.refs) job.refs = await api.uploadImages(job.threadId, job.images);
      await api.queue(job.threadId, job.text, job.refs ?? []);
      outbox.remove(job.id);
    } catch (e) {
      outbox.fail(job.id, e.message || '发送失败');
    }
  }

  // 把输入框里的图片传到服务器，返回文件引用；失败返回 null。没有图片直接返回 []
  async function uploadAttachments(threadId, images) {
    if (!images.length) return [];
    uploading = true;
    sync();
    try {
      return await api.uploadImages(threadId, images);
    } catch (e) {
      toast(e.message, 'error');
      return null;
    } finally {
      uploading = false;
      sync();
    }
  }

  function clearInput() {
    ta.value = '';
    attachments.clear();
    pathRefs.clear();
    saveDraft();
    autosize();
    sync();
  }

  // 把输入框里的内容（文字 + 图片）放进待发送区（还没发出去，可以继续改）
  async function stage() {
    const t = activeThread();
    const body = ta.value.trim();
    const images = attachments.list();
    const paths = pathRefs.list();
    if (!t || !canSend(mode()) || uploading || (!body && !images.length && !paths.length)) return;
    const text = joinPaths(body, paths);
    if (paths.length && text.length > MAX_MESSAGE_CHARS) return toast(`文字加路径超过 ${MAX_MESSAGE_CHARS} 字了，请精简一下`, 'error');

    const threadId = t.id;
    const refs = await uploadAttachments(threadId, images);
    if (refs === null) return;
    staged.add(threadId, { text, images: refs });

    if (store.get('activeId') === threadId) clearInput();
    else {
      // 上传期间切走了：别动现在这个对话的输入框，只清原来那个对话的草稿和路径卡片
      localStorage.removeItem(DRAFT_PREFIX + threadId);
      pathRefs.clear(threadId);
    }
  }

  // 点待发送卡片的 ↑：真正发出去
  async function deliverStaged(item) {
    const t = activeThread();
    const m = mode();
    if (!t || !canSend(m)) return;
    const threadId = t.id;

    queueingIds.add(item.id);
    sync();
    try {
      if (m === 'reply') {
        if (busy) return toast('上一条还在发送，请稍等', 'error');
        // 回复走 websocket，要带图片本体：把卡片里的图片从服务器读回来
        const images = await Promise.all(item.images.map(urlToImageData));
        busy = true;
        inflight = { staged: true, threadId, id: item.id };
        lastSent[threadId] = splitPaths(item.text).body; // ↑ 召回时只召回正文，路径段不带回输入框
        // 服务端确认后在 reply:ack 里把这张卡片移出待发送区；输入框里的草稿不动
        const sent = ctx.sendReply({ threadId, sessionId: t.waitingSessionId, text: item.text, images, end: false });
        if (!sent) return onReplyError(NO_CONNECTION);
        armAckTimer();
        return;
      }
      await api.queue(threadId, item.text, item.images);
      lastSent[threadId] = splitPaths(item.text).body; // ↑ 召回时只召回正文，路径段不带回输入框
      staged.remove(threadId, item.id);
    } catch (e) {
      toast(e.message || '发送失败', 'error');
    } finally {
      queueingIds.delete(item.id);
      sync();
    }
  }

  // 回复有结果了（确认 / 失败 / 超时）：收尾 + 更新对应的气泡或待发送卡片
  function finishReply(error) {
    clearTimeout(ackTimer);
    busy = false;
    const cur = inflight;
    inflight = null;
    if (cur?.outboxId) {
      if (error) outbox.fail(cur.outboxId, error);
      else outbox.remove(cur.outboxId);
    } else if (cur?.staged && !error) {
      staged.remove(cur.threadId, cur.id);
    }
    sync();
    return cur;
  }

  function onReplyError(msg) {
    const cur = finishReply(msg || '发送失败');
    if (!cur?.outboxId) toast(msg || '发送失败', 'error'); // 气泡上已经写了原因的，就不再弹提示
  }

  // 发出后迟迟没有确认：不能让用户一直看着“发送中”
  function armAckTimer() {
    clearTimeout(ackTimer);
    ackTimer = setTimeout(() => onReplyError('服务器没有响应，请重试'), ACK_TIMEOUT_MS);
  }

  bus.on('reply:ack', () => {
    const cur = finishReply();
    if (!cur?.staged) ta.focus();
  });
  bus.on('reply:error', onReplyError);

  // 按钮/Enter：AI 在等你 -> 直接回复；AI 工作中 -> 先放进待发送区
  const submit = () => (mode() === 'queue' ? stage() : send());
  sendBtn.addEventListener('click', submit);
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
      if (e.metaKey || e.ctrlKey) send(); // ⌘/Ctrl+Enter：不经待发送区，直接发出
      else submit();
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
      return;
    }
    // 粘贴的是路径（Cursor / Finder 里“复制路径”）：服务端核对确实存在就变成文件卡片；不存在就当普通文字照常粘进去
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!parsePathText(text)) return;
    e.preventDefault();
    const [from, to] = [ta.selectionStart, ta.selectionEnd];
    pathRefs.addFromText(text).then((ok) => {
      if (ok) return;
      ta.setRangeText(text, from, to, 'end');
      ta.dispatchEvent(new Event('input'));
    });
  });

  // + ：图片走浏览器选择框；文件 / 文件夹由服务端弹系统选择框，只拿路径，不上传
  attachBtn.addEventListener('click', () =>
    openMenu(attachBtn, [
      { label: '添加图片', icon: 'image', onClick: () => fileInput.click() },
      { label: '选择文件…', icon: 'file', onClick: () => pathRefs.pick('file') },
      { label: '选择文件夹…', icon: 'folder', onClick: () => pathRefs.pick('folder') },
    ])
  );
  fileInput.addEventListener('change', () => {
    attachments.addFiles(fileInput.files);
    fileInput.value = '';
  });

  // 全页拖拽：图片（Files）；从 Cursor 文件树拖入的文件 / 文件夹带着 file:// 链接，变成路径卡片
  let dragDepth = 0;
  const dragTypes = (e) => [...(e.dataTransfer?.types || [])];
  const hasFiles = (e) => dragTypes(e).includes('Files');
  const hasLink = (e) => dragTypes(e).includes('text/uri-list');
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
  document.addEventListener('dragover', (e) => (hasFiles(e) || hasLink(e)) && e.preventDefault());
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e) && !hasLink(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.remove('show');
    if (!canSend(mode())) return;

    const dropped = [...e.dataTransfer.files];
    const images = dropped.filter((f) => f.type.startsWith('image/'));
    const others = dropped.length - images.length;
    if (images.length) attachments.addFiles(images);

    // 路径：从文件树拖入（或 Safari 从 Finder 拖入）时带着 file:// 链接；已经当图片添加的不再重复添加
    const imageNames = new Set(images.map((f) => f.name));
    const linkText = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '')
      .split(/\r?\n/)
      .filter((l) => !imageNames.has(baseName(fromFileUri(l.trim()) ?? l.trim())))
      .join('\n');
    // 拖进来的只是普通链接 / 文字（上面拦掉了默认行为）：照常插进输入框
    const plainText = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list') || ''; // 事件结束后就读不到了，先取出来
    const insertPlain = () => {
      if (!plainText || dropped.length) return;
      ta.setRangeText(plainText, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input'));
    };
    if (parsePathText(linkText)) {
      pathRefs.addFromText(linkText).then((ok) => {
        if (ok) return;
        if (others) toast(NO_PATH_HINT, 'error', 5200);
        else insertPlain();
      });
    } else if (others) {
      toast(NO_PATH_HINT, 'error', 5200); // 浏览器拿不到从 Finder 拖进来的文件的路径
    } else {
      insertPlain();
    }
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
