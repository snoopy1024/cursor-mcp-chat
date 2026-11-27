// 单条消息的渲染：AI（Markdown，无气泡）/ 用户（右侧气泡，可带图片）/ 系统提示
import { store } from '../core/state.js';
import { bus } from '../core/bus.js';
import { api } from '../core/api.js';
import { outbox } from '../core/outbox.js';
import { h, fmtTime, fmtElapsed, copyText } from '../core/utils.js';
import { icon } from '../core/icons.js';
import { renderMarkdown } from '../core/markdown.js';
import { splitPaths } from '../core/path-refs.js';
import { openLightbox } from './lightbox.js';
import { renderPathChips } from './path-chip.js';
import { toast } from './toast.js';

// 撤回一条“排队中、AI 还没取走”的指令：气泡直接消失（服务端标记撤回后推回更新，见 message-list.js），
// 原文和图片回到输入框（见 composer.js 的 composer:restore），改完直接发
function withdrawButton(m) {
  const btn = h('button', { type: 'button', title: '撤回这条指令，内容回到输入框', text: '撤回' });
  btn.addEventListener('click', async () => {
    const threadId = store.get('activeId');
    if (!threadId || !m.pendingId) return;
    btn.disabled = true;
    try {
      const { text, images } = await api.withdraw(threadId, m.pendingId);
      bus.emit('composer:restore', { threadId, text, images });
    } catch (e) {
      btn.disabled = false;
      toast(e.message, 'error'); // 多半是 AI 刚好取走了
    }
  });
  return btn;
}

// 实时发出的指令气泡底部的状态：排队中（可撤回）。
// AI 取走之后什么都不显示，和普通发送成功的消息一模一样（返回空数组）；小字不带颜色，不抢眼。
// 撤回的指令不会走到这里（整条消息不显示，见 core/message-visibility.js）
function queuedStatus(m) {
  if (m.delivered) return [];
  return [h('span', { class: 'q-state wait', title: 'AI 还没取走，它调用下一个工具时就会收到', text: '排队中…' }), withdrawButton(m)];
}

// 复制：图标按钮（ChatGPT 风格），成功后短暂变成对勾
function copyButton(getText) {
  const btn = h('button', { type: 'button', class: 'ic', title: '复制', 'aria-label': '复制' }, icon('copy', 16));
  btn.addEventListener('click', async () => {
    const ok = await copyText(getText());
    btn.replaceChildren(icon(ok ? 'check' : 'copy', 16));
    btn.title = ok ? '已复制' : '复制失败';
    setTimeout(() => {
      btn.replaceChildren(icon('copy', 16));
      btn.title = '复制';
    }, 1400);
  });
  return btn;
}

// 这一轮 AI 执行了多久：汇报顶部的“用时 47 秒”（不到 1 秒的不显示）
function turnTime(elapsedMs) {
  return elapsedMs >= 1000 ? h('div', { class: 'turn-time', text: `用时 ${fmtElapsed(elapsedMs)}` }) : null;
}

function buildAi(m, opts) {
  const body = h('div', { class: 'md' });
  renderMarkdown(body, m.text);

  return h(
    'div',
    { class: 'msg ai', dataset: { id: m.id } },
    h(
      'div',
      { class: 'msg-col' },
      turnTime(opts.elapsedMs),
      body,
      h('div', { class: 'msg-foot' }, copyButton(() => m.text), h('span', { class: 'time', text: fmtTime(m.ts) }))
    )
  );
}

// 用户消息里的图片：点开看大图
function imageStrip(images) {
  return h(
    'div',
    { class: 'imgs' },
    images.map((img) => {
      const node = h('img', { src: img.url, alt: img.name, loading: 'lazy' });
      node.addEventListener('click', () => openLightbox(img.url));
      return node;
    })
  );
}

// 用户消息末尾的“附带路径”段：不显示成一坨路径文字，画成文件 / 文件夹卡片（点一下复制路径）
function pathStrip(refs) {
  const strip = h('div', { class: 'pchips' });
  renderPathChips(strip, refs);
  return strip;
}

// 图片、路径卡片、正文气泡：消息和“发送中”气泡共用
function userContent(col, { text, images }) {
  const { body, refs } = splitPaths(text);
  if (images?.length) col.append(imageStrip(images));
  if (refs.length) col.append(pathStrip(refs));
  if (body) col.append(h('div', { class: 'bubble', text: body }));
}

function buildUser(m) {
  const col = h('div', { class: 'msg-col' });
  userContent(col, m);

  const foot = h('div', { class: 'msg-foot' }, h('span', { text: fmtTime(m.ts) }));
  if (m.kind === 'queued') {
    const status = queuedStatus(m);
    if (status.length) foot.classList.add('pinned'); // 排队中要一直看得见；取走后和普通消息一样，悬停才显示时间和复制
    foot.append(...status);
  }
  if (m.text) foot.append(copyButton(() => m.text));
  col.append(foot);

  return h('div', { class: 'msg user', dataset: { id: m.id } }, col);
}

function buildSystem(m) {
  return h('div', { class: `msg system ${m.kind}`, dataset: { id: m.id } }, h('span', { class: 'sys-pill', text: m.text }));
}

/** 点了发送、服务端还没确认的消息：发送中（转圈）/ 发送失败（原因 + 重试 + 删除） */
export function createPendingEl(item) {
  const col = h('div', { class: 'msg-col' });
  userContent(col, item);

  const foot = h('div', { class: 'msg-foot pinned' });
  if (item.status === 'failed') {
    const retry = h('button', { type: 'button', title: '重新发送', text: '重试' });
    retry.addEventListener('click', () => item.retry?.());
    const drop = h('button', { type: 'button', title: '不发了，删掉这条', text: '删除' });
    drop.addEventListener('click', () => outbox.remove(item.id));
    foot.append(h('span', { class: 'tag failed', title: item.error, text: '发送失败' }), h('span', { class: 'why', title: item.error, text: item.error }), retry, drop);
  } else {
    foot.append(h('span', { class: 'tag sending' }, h('i', { class: 'spin' }), '发送中…'));
  }
  col.append(foot);

  return h('div', { class: `msg user pending ${item.status}`, dataset: { pending: item.id } }, col);
}

/** opts.elapsedMs：AI 汇报这一轮用了多久（毫秒），由消息流按上下文算出 */
export function createMessageEl(m, opts = {}) {
  if (m.role === 'ai') return buildAi(m, opts);
  if (m.role === 'user') return buildUser(m);
  return buildSystem(m);
}
