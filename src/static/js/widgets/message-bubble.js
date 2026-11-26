// 单条消息的渲染：AI（Markdown，无气泡）/ 用户（右侧气泡，可带图片）/ 系统提示
import { h, fmtTime, copyText } from '../core/utils.js';
import { renderMarkdown } from '../core/markdown.js';
import { openLightbox } from './lightbox.js';

const COLLAPSE_PX = 1000; // AI 消息超过这个高度才折叠

function copyButton(getText) {
  const btn = h('button', { type: 'button', text: '复制' });
  btn.addEventListener('click', async () => {
    const ok = await copyText(getText());
    btn.textContent = ok ? '已复制' : '复制失败';
    setTimeout(() => (btn.textContent = '复制'), 1400);
  });
  return btn;
}

function buildAi(m) {
  const body = h('div', { class: 'md' });
  renderMarkdown(body, m.text);
  const wrap = h('div', { class: 'collapsible' }, body);
  const toggle = h('button', { class: 'collapse-toggle hidden', type: 'button', text: '展开全部' });
  toggle.addEventListener('click', () => {
    const collapsed = wrap.classList.toggle('is-collapsed');
    toggle.textContent = collapsed ? '展开全部' : '收起';
  });

  const el = h(
    'div',
    { class: 'msg ai', dataset: { id: m.id } },
    h('div', { class: 'avatar', text: 'AI' }),
    h('div', { class: 'msg-col' }, wrap, toggle, h('div', { class: 'msg-foot' }, h('span', { text: fmtTime(m.ts) }), copyButton(() => m.text)))
  );

  // 等元素挂到页面上之后再量高度
  requestAnimationFrame(() => {
    if (body.scrollHeight > COLLAPSE_PX) {
      wrap.classList.add('is-collapsed');
      toggle.classList.remove('hidden');
    }
  });
  return el;
}

function buildUser(m) {
  const col = h('div', { class: 'msg-col' });

  if (m.images?.length) {
    col.append(
      h(
        'div',
        { class: 'imgs' },
        m.images.map((img) => {
          const node = h('img', { src: img.url, alt: img.name, loading: 'lazy' });
          node.addEventListener('click', () => openLightbox(img.url));
          return node;
        })
      )
    );
  }
  if (m.text) col.append(h('div', { class: 'bubble', text: m.text }));

  const foot = h('div', { class: 'msg-foot' }, h('span', { text: fmtTime(m.ts) }));
  if (m.kind === 'queued') {
    foot.classList.add('pinned');
    foot.append(
      m.delivered
        ? h('span', { class: 'tag delivered', text: 'AI 已取走' })
        : h('span', { class: 'tag queued', title: 'AI 下次检查指令时会取走', text: '排队中' })
    );
  }
  if (m.text) foot.append(copyButton(() => m.text));
  col.append(foot);

  return h('div', { class: 'msg user', dataset: { id: m.id } }, col);
}

function buildSystem(m) {
  return h('div', { class: `msg system ${m.kind}`, dataset: { id: m.id } }, h('span', { class: 'sys-pill', text: m.text }));
}

export function createMessageEl(m) {
  if (m.role === 'ai') return buildAi(m);
  if (m.role === 'user') return buildUser(m);
  return buildSystem(m);
}
