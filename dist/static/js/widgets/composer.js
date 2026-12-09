// 输入框：Enter 发送 / Shift+Enter 换行、粘贴拖拽图片、草稿；
// 没发出去的内容按对话各存一份（文字草稿 / 图片 / 路径卡片），切换对话再切回来都还在；
// 排版像 ChatGPT：文字在上，下面一行工具栏（左 +，右 发送）；
// AI 在等你 -> 直接回复（placeholder「继续回复Cursor」；倒计时和「结束对话」按钮在聊天页右上角，见 end-chat.js）；
// AI 工作中 -> 发送按钮变成「排队」：Enter 放进上方的“排队区”，AI 下次汇报时自动作为回复发出（见 auto-send.js）；
//              想让 AI 马上收到，点卡片的 ↑（⌘/Ctrl+Enter 也行）：AI 调用下一个工具时就会收到
// Cursor 那边已经没人在收（对话结束 / 被中止 / 被关闭），或页面和服务断开了 -> 发送按钮置灰，提示原因；
//              输入框照常能输入、能删除（里面已有内容时不能被锁死），AI 重新来等 / 重新连上时发送自动恢复
// 直接发出的消息会先在聊天里显示“发送中”气泡，服务端确认后变成正式消息，失败则标红并可重试（见 core/outbox.js）
import { store, activeThread } from '../core/state.js';
import { bus } from '../core/bus.js';
import { api } from '../core/api.js';
import { outbox } from '../core/outbox.js';
import { staged } from '../core/staged.js';
import { urlToImageData } from '../core/image-data.js';
import { MAX_IMAGES } from '../core/limits.js';
import { composerAccess, composerMode, composerPlaceholder } from '../core/thread-state.js';
import { icon } from '../core/icons.js';
import { h } from '../core/utils.js';
import { MAX_MESSAGE_CHARS, baseName, fromFileUri, joinPaths, parsePathText, splitPaths } from '../core/path-refs.js';
import { createAttachments } from './image-attachments.js';
import { createPathAttachments } from './path-attachments.js';
import { mountAutoSend } from './auto-send.js';
import { mountStaging } from './staging.js';
import { openMenu } from './thread-menu.js';
import { toast } from './toast.js';

const DRAFT_PREFIX = 'cf_draft_';
const END_TEXT = '好的，本次对话到此结束，谢谢。请不要再调用反馈工具。';
const ACK_TIMEOUT_MS = 20000; // 回复发出后这么久还没收到服务端确认，就当发送失败
const NO_CONNECTION = '连接中断，请等待重连后重试';
const OFFLINE_FAIL = 'AI 已不在等你，请回到 Cursor 发一条消息后再重试';
const OFFLINE_TIP = '对话已停止，请回到 Cursor 发消息';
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
  // AI 工作中按钮变成带字的「排队」（图标隐藏），让人知道这个功能；其余时候只有一个向上的箭头
  const sendBtn = h('button', { class: 'cp-send', type: 'button' }, icon('arrowUp', 18), h('span', { class: 'cp-send-txt', text: '排队' }));
  // 文字在上，下面一行工具栏：左边 +，右边发送（像 ChatGPT）
  const boxEl = h('div', { class: 'cp-box' }, pathsRoot, previews, ta, h('div', { class: 'cp-bar' }, attachBtn, sendBtn));

  const dropOverlay = h('div', { class: 'drop-overlay', text: '松开以添加图片' });
  const stagingRoot = h('div', { class: 'stg hidden' });

  root.append(h('div', { class: 'cp' }, h('div', { class: 'cp-inner' }, stagingRoot, boxEl, hint)), fileInput, dropOverlay);

  let busy = false; // 有一条回复正在发给服务端（等确认）
  let uploading = false; // 正在把图片传到服务器（加入待发送区时）
  let ackTimer = 0;
  // 正在等服务端确认的回复：{ outboxId, restore? }（直接发的 / 排队区自动发出的，后者发不出去要放回卡片）
  // 或 { staged: true, threadId, id }（点了排队区卡片的 ↑，以回复方式发出）
  let inflight = null;
  const queueingIds = new Set(); // 正在实时发出（等服务端返回）的排队卡片
  const lastSent = {}; // threadId -> 上一条发送的文字，用 ↑ 召回

  const attachments = createAttachments(previews, () => sync());
  const pathRefs = createPathAttachments(pathsRoot, () => sync());
  const stagingUi = mountStaging(stagingRoot, {
    onSend: (item) => deliverStaged(item),
    getMode: () => mode(),
    isBusy: (id) => (inflight?.staged && inflight.id === id) || queueingIds.has(id),
  });
  // AI 汇报时，排队区的卡片自动合并成一条回复发出；正在编辑 / 正被 ↑ 发出的卡片它不碰，免得按旧文字发走、或者同一张卡片发两遍
  const autoSend = mountAutoSend({
    isBusy: () => busy,
    isLocked: (id) => stagingUi.isEditing(id) || queueingIds.has(id) || (inflight?.staged && inflight.id === id),
    deliver: (p) => deliverAuto(p),
  });

  // none 没选对话 / offline Cursor 那边没人在收 / reply AI 在等你 / queue AI 在工作，先排队
  const modeOf = composerMode;
  const mode = () => modeOf(activeThread());
  // 此刻能不能发：有对话、Cursor 那边有人在收、页面连着服务（见 thread-state.js 的 composerAccess）
  // 页面刚打开、第一次连接还没结果时按“连着”算，免得一打开就闪一下“连接中断”
  const online = () => store.get('connected') || !store.get('linkKnown');
  const access = () => composerAccess(activeThread(), online());

  function syncPlaceholder() {
    const text = composerPlaceholder(activeThread(), online());
    if (ta.placeholder !== text) ta.placeholder = text;
  }

  function sync() {
    const m = mode();
    const { typing, sending: open, reason } = access();
    const hasContent = !!ta.value.trim() || attachments.count() > 0 || pathRefs.count() > 0;
    boxEl.classList.toggle('is-queue', m === 'queue');
    boxEl.classList.toggle('is-offline', m === 'offline');
    ta.disabled = !typing; // 断线 / 对话停了照样能输入、能删：只有没选对话才锁住
    attachBtn.disabled = !open;
    sendBtn.disabled = busy || uploading || !open || !hasContent;
    const sendLabel =
      reason === 'offline'
        ? OFFLINE_TIP
        : reason === 'disconnected'
          ? NO_CONNECTION
          : uploading
            ? '上传中…'
            : busy
              ? '发送中…'
              : m === 'queue'
                ? '排队：Cursor 执行完后自动发送'
                : '发送';
    sendBtn.title = sendLabel;
    sendBtn.setAttribute('aria-label', sendLabel);
    sendBtn.classList.toggle('is-loading', open && (uploading || busy));
    syncPlaceholder();
    const count = attachments.count();
    const imgHint = count ? `图片 ${count}/${MAX_IMAGES}` : `可粘贴/拖拽图片（最多 ${MAX_IMAGES} 张）`;
    hint.textContent =
      reason === 'disconnected'
        ? '连接中断，正在重连… 写下的内容会留在输入框里，连上后再发送'
        : m === 'reply'
          ? `Enter 发送 · Shift+Enter 换行 · ${imgHint}`
          : m === 'queue'
            ? `Enter 排队，Cursor 执行完后自动发送 · ${imgHint}`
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
    attachments.switchTo(id); // 图片、路径卡片都按对话各存一份，切回来还在（别在这里清空）
    pathRefs.switchTo(id);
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

  // 发不出去：排队区自动发出的（带 restore）不丢，卡片放回排队区；直接发出的气泡标红，可重试。
  // unsure：不确定有没有送到（等确认超时 / 发的时候断线了）。这时不能放回卡片——万一其实已经送到，下次汇报会再发一遍；
  // 留一个标红的气泡，重连后消息如果其实已经在聊天里，气泡会自己消失（见 core/outbox.js 的 reconcile），没送到再点“重试”
  function failJob(job, msg, { unsure = false } = {}) {
    if (!job.restore || unsure) return outbox.fail(job.id, job.restore ? `${msg}，可能已经送到了，没看到再点重试` : msg);
    outbox.remove(job.id);
    job.restore();
    toast(`排队的指令没发出去，已放回排队区：${msg}`, 'error', 5200);
  }

  async function deliver(job) {
    const t = store.get('threads').find((x) => x.id === job.threadId);
    if (!t) return failJob(job, '对话已不存在');
    // 重试时对话可能已经停了：别再发给没人收的对话
    if (modeOf(t) === 'offline') return failJob(job, OFFLINE_FAIL);
    outbox.sending(job.id);

    // AI 在等你：走 websocket，等服务端确认
    if (modeOf(t) === 'reply') {
      if (busy) return failJob(job, '上一条还在发送，请稍后重试');
      busy = true;
      inflight = { outboxId: job.id, restore: job.restore };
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
      failJob(job, e.message || '发送失败', { unsure: !e.status }); // 没有 status = 网络层出错，请求可能已经到了服务端
    }
  }

  // 排队区自动发出（见 auto-send.js）：和直接回复一样先在聊天里放“发送中”气泡；
  // 确定没发出去时 restore 把卡片放回排队区，不确定时留一个可重试的气泡（见 failJob）
  function deliverAuto({ threadId, text, images, restore }) {
    const job = { threadId, text, images, end: false, restore };
    const item = outbox.add(threadId, { text, images: images.map(({ name, data }) => ({ name, url: data })), retry: () => deliver(job) });
    job.id = item.id;
    deliver(job);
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
      // 上传期间切走了：别动现在这个对话的输入框，只清原来那个对话的草稿、图片和路径卡片
      localStorage.removeItem(DRAFT_PREFIX + threadId);
      attachments.clear(threadId);
      pathRefs.clear(threadId);
    }
    // 图片还在上传的时候 AI 汇报了：这张卡片进来时已经没有“刚变成等你回复”的那一刻了，现在就发出去
    autoSend.dueNow(threadId);
  }

  // 撤回回来的指令（见 message-bubble.js）：文字、图片、路径回到输入框，改完直接发。
  // 输入框里已经有字：撤回的放前面，原来的接在后面，谁也不丢。
  // 放不回输入框（已经切到别的对话 / 读图失败 / 图片加起来超过上限）就退而放进排队区，内容绝不丢
  async function restoreToInput({ threadId, text, images }) {
    const toTray = (why) => {
      staged.add(threadId, { text, images });
      toast(`${why}，撤回的内容放进了排队区`, 'info', 4200);
    };
    const away = () => store.get('activeId') !== threadId;
    if (away()) return toTray('已经切到别的对话');
    if (attachments.count() + images.length > MAX_IMAGES) return toTray(`图片加起来超过 ${MAX_IMAGES} 张`);
    let data;
    try {
      data = await Promise.all(images.map(urlToImageData));
    } catch (e) {
      return toTray(e.message || '图片读取失败');
    }
    if (away() || attachments.count() + data.length > MAX_IMAGES) return toTray(away() ? '已经切到别的对话' : `图片加起来超过 ${MAX_IMAGES} 张`);

    const { body, refs } = splitPaths(text);
    ta.value = [body, ta.value.trim()].filter(Boolean).join('\n\n');
    attachments.addData(threadId, data);
    pathRefs.addRefs(threadId, refs);
    saveDraft();
    autosize();
    sync();
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  bus.on('composer:restore', restoreToInput);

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

  // 回复有结果了（确认 / 失败 / 超时）：收尾 + 更新对应的气泡或待发送卡片。unsure：不确定有没有送到（见 failJob）
  function finishReply(error, unsure = false) {
    clearTimeout(ackTimer);
    busy = false;
    const cur = inflight;
    inflight = null;
    if (cur?.outboxId) {
      if (!error) outbox.remove(cur.outboxId);
      else failJob({ id: cur.outboxId, restore: cur.restore }, error, { unsure });
    } else if (cur?.staged && !error) {
      staged.remove(cur.threadId, cur.id);
    }
    sync();
    queueMicrotask(autoSend.flush); // 上一条发完了：排队等着自动发出的对话可以接着发
    return cur;
  }

  function onReplyError(msg, unsure = false) {
    const cur = finishReply(msg || '发送失败', unsure);
    if (cur?.outboxId) return; // 气泡上已经写了原因的，就不再弹提示
    // 点 ↑ 发的卡片没有气泡：不确定有没有送到时，提醒先看聊天里有没有，别直接重发
    const note = cur?.staged && unsure ? '（可能已经送到了，聊天里没看到再点 ↑ 重试）' : '';
    toast(`${msg || '发送失败'}${note}`, 'error');
  }

  // 发出后迟迟没有确认：不能让用户一直看着“发送中”（这时消息可能已经送到，只是确认没回来）
  function armAckTimer() {
    clearTimeout(ackTimer);
    ackTimer = setTimeout(() => onReplyError('服务器没有响应，请重试', true), ACK_TIMEOUT_MS);
  }

  bus.on('reply:ack', () => {
    const cur = finishReply();
    if (!cur?.staged && !cur?.restore) ta.focus(); // 排队区自动发出的不抢焦点，用户可能正在别处操作
  });
  bus.on('reply:error', (msg) => onReplyError(msg)); // 服务端明确拒绝：确定没送到
  bus.on('reply:lost', (msg) => onReplyError(msg, true)); // 连接断了：发出去的那条不知道有没有到

  // 按钮/Enter：AI 在等你 -> 直接回复；AI 工作中 -> 排队（放进排队区，AI 汇报后自动发出）
  // 发不了时（Cursor 没人在收 / 页面断线）按 Enter 不再毫无反应：说明原因，输入框里的内容原样保留
  const sendable = () => {
    const { sending, reason } = access();
    if (!sending && reason && reason !== 'none') toast(reason === 'offline' ? OFFLINE_TIP : NO_CONNECTION, 'info');
    return sending;
  };
  const submit = () => sendable() && (mode() === 'queue' ? stage() : send());
  sendBtn.addEventListener('click', submit);

  // 右上角「结束对话」按钮确认后（见 end-chat.js）：只发那一句固定的话，不带输入框里的内容、也不动输入框。
  // 弹窗开着的时候状态可能已经变了（AI 走了 / 别的标签页已回复过），所以这里要重新判断
  bus.on('chat:end', () => {
    if (mode() !== 'reply') return toast('AI 已经不在等你回复了，没有可结束的等待', 'error');
    if (busy || uploading) return toast('上一条还在发送，请稍后再试', 'error');
    if (!store.get('connected')) return toast(NO_CONNECTION, 'error');
    send({ text: END_TEXT, end: true });
  });

  ta.addEventListener('input', () => {
    autosize();
    saveDraft();
    sync();
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) sendable() && send(); // ⌘/Ctrl+Enter：不经排队区，直接发出（提示文案里不再宣传，快捷键保留）
      else submit();
    } else if (e.key === 'ArrowUp' && !ta.value) {
      const prev = lastSent[store.get('activeId')];
      if (prev) {
        e.preventDefault();
        ta.value = prev;
        saveDraft(); // 召回的字也是草稿：不存的话，切走再切回来就没了
        autosize();
        sync();
      }
    }
  });
  ta.addEventListener('paste', (e) => {
    if (!access().sending) return; // 发不了的时候只当普通文字粘贴，不去建图片 / 路径卡片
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
    if (!access().sending) return;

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
  store.on(['connected', 'linkKnown'], sync);
  store.on('threads', (threads) => {
    if (threads.length) attachments.prune(threads.map((t) => t.id)); // 对话被删了就清掉它没发出去的图片；列表还没加载出来时（空）不能清
    sync();
    const now = mode();
    // AI 刚开始等你：自动聚焦输入框，直接开打
    if (prevMode !== 'reply' && now === 'reply' && document.hasFocus()) ta.focus();
    prevMode = now;
  });
  loadDraft();
}
