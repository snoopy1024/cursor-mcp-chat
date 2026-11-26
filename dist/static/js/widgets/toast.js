import { h } from '../core/utils.js';

export function toast(text, type = 'info', ms = 3200) {
  const root = document.getElementById('toasts');
  const el = h('div', { class: `toast ${type}`, text });
  root.append(el);
  setTimeout(() => el.remove(), ms);
}
