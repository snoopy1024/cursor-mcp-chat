// Markdown 渲染：marked 解析 -> DOMPurify 过滤（防 XSS）-> highlight.js 高亮 -> 代码块加复制按钮
// highlight.js 体积最大（129KB）：第一次遇到带语言的代码块才加载，没有代码块的对话不用下载
import { h, copyText } from './utils.js';

const { marked, DOMPurify } = window;

marked.use({ gfm: true, breaks: true });

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

let hljsLoading;

/** 按需加载 highlight.js；加载失败返回 undefined（代码块保持纯文本） */
function loadHighlighter() {
  if (window.hljs) return Promise.resolve(window.hljs);
  hljsLoading ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = '/vendor/highlight.min.js';
    script.onload = () => resolve(window.hljs);
    script.onerror = () => resolve(undefined);
    document.head.append(script);
  });
  return hljsLoading;
}

function highlight(hljs, code, lang) {
  if (!hljs || !hljs.getLanguage(lang)) return;
  try {
    hljs.highlightElement(code);
  } catch {
    // 高亮失败就保持纯文本
  }
}

function enhanceCodeBlocks(root) {
  root.querySelectorAll('pre > code').forEach((code) => {
    const pre = code.parentElement;
    const lang = (/language-([\w+-]+)/.exec(code.className) || [])[1] || '';
    if (lang) {
      if (window.hljs) highlight(window.hljs, code, lang);
      else void loadHighlighter().then((hljs) => highlight(hljs, code, lang));
    }
    const copy = h('button', { type: 'button', text: '复制' });
    copy.addEventListener('click', async () => {
      const ok = await copyText(code.textContent || '');
      copy.textContent = ok ? '已复制' : '复制失败';
      setTimeout(() => (copy.textContent = '复制'), 1400);
    });
    const block = h('div', { class: 'code-block' }, h('div', { class: 'code-head' }, h('span', { text: lang || 'text' }), copy));
    pre.classList.add('in-block');
    pre.replaceWith(block);
    block.append(pre);
  });

  root.querySelectorAll('table').forEach((t) => {
    const wrap = h('div', { class: 'table-wrap' });
    t.replaceWith(wrap);
    wrap.append(t);
  });
}

export function renderMarkdown(el, markdown) {
  const html = DOMPurify.sanitize(marked.parse(markdown || ''));
  el.innerHTML = html;
  enhanceCodeBlocks(el);
}
