// 浮动二级菜单（ChatGPT 风格）：点对话右侧的「⋯」弹出，里面放重命名 / 删除等操作
import { icon } from '../core/icons.js';
import { h } from '../core/utils.js';

let current = null; // { el, anchor, onClose }
let lastClosed = { anchor: null, at: 0 };

export function closeMenu() {
  if (!current) return;
  const { el, anchor, onClose } = current;
  current = null;
  lastClosed = { anchor, at: Date.now() };
  el.remove();
  anchor.classList.remove('menu-open');
  anchor.closest('.tl-item')?.classList.remove('menu-open');
  document.removeEventListener('pointerdown', onOutside, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', closeMenu);
  window.removeEventListener('blur', closeMenu);
  onClose?.();
}

function onOutside(e) {
  if (current && !current.el.contains(e.target)) closeMenu();
}

function onKey(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeMenu();
  }
}

/**
 * 在 anchor 旁边弹出菜单。items: [{ label, icon, danger, onClick }]
 * 菜单开着时再点同一个 anchor 是收起：点下去时菜单已经被「点在外面」关掉了，
 * 随后的 click 不能又把它弹开。
 */
export function openMenu(anchor, items, { onClose } = {}) {
  if (lastClosed.anchor === anchor && Date.now() - lastClosed.at < 300) return;
  closeMenu();

  const el = h(
    'div',
    { class: 'menu', role: 'menu' },
    items.map((it) => {
      const btn = h(
        'button',
        { type: 'button', class: `menu-item${it.danger ? ' danger' : ''}`, role: 'menuitem' },
        icon(it.icon, 18),
        h('span', { text: it.label })
      );
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu();
        it.onClick();
      });
      return btn;
    })
  );
  document.body.append(el);
  anchor.classList.add('menu-open');
  anchor.closest('.tl-item')?.classList.add('menu-open');

  // 定位：默认在「⋯」下方、左边对齐；放不下就往上 / 往左挪
  const a = anchor.getBoundingClientRect();
  const m = el.getBoundingClientRect();
  const margin = 8;
  const left = Math.min(a.left, window.innerWidth - m.width - margin);
  let top = a.bottom + 6;
  if (top + m.height > window.innerHeight - margin) top = Math.max(margin, a.top - m.height - 6);
  el.style.left = `${Math.max(margin, left)}px`;
  el.style.top = `${top}px`;

  current = { el, anchor, onClose };
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', closeMenu);
  window.addEventListener('blur', closeMenu);
  el.querySelector('.menu-item')?.focus({ preventScroll: true });
}
