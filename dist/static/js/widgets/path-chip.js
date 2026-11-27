// 路径卡片：[图标] 名字  所在目录  [×]。输入框、待发送区、聊天消息里的文件 / 文件夹附件都用它。
// 点卡片复制完整路径；传了 onRemove 才有右边的 ×（只有还没发出去的才能删）。
import { icon } from '../core/icons.js';
import { shortDir } from '../core/path-refs.js';
import { h, copyText } from '../core/utils.js';
import { toast } from './toast.js';

async function copyPath(ref) {
  const ok = await copyText(ref.path);
  toast(ok ? '已复制路径' : '复制失败', ok ? 'ok' : 'error', 1600);
}

/** ref: { path, kind: 'file' | 'folder', name, dir }；opts.onRemove(ref)：有的话显示 × */
export function createPathChip(ref, { onRemove } = {}) {
  const chip = h(
    'div',
    { class: `pchip is-${ref.kind}`, title: `${ref.path}\n点击复制路径`, role: 'button', tabindex: '0' },
    h('span', { class: 'pchip-ic' }, icon(ref.kind === 'folder' ? 'folder' : 'file', 18)),
    h(
      'span',
      { class: 'pchip-txt' },
      h('span', { class: 'pchip-name', text: ref.name }),
      h('span', { class: 'pchip-dir', text: ref.dir ? shortDir(ref.dir) : ref.kind === 'folder' ? '文件夹' : '文件' })
    )
  );
  chip.addEventListener('click', () => copyPath(ref));
  chip.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      copyPath(ref);
    }
  });

  if (onRemove) {
    const x = h('button', { class: 'pchip-x', type: 'button', title: '移除', 'aria-label': `移除 ${ref.name}`, text: '×' });
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      onRemove(ref);
    });
    chip.append(x);
  }
  return chip;
}

/** 把 refs 画进 root（root 是 .pchips 之类的容器）；没有 refs 时自动隐藏 */
export function renderPathChips(root, refs, opts = {}) {
  root.replaceChildren(...refs.map((ref) => createPathChip(ref, opts.onRemove ? { onRemove: opts.onRemove } : {})));
  root.classList.toggle('hidden', !refs.length);
}
