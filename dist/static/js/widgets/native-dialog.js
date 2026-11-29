import { h } from '../core/utils.js';

export function mountDialog(className, titleId) {
  const dialog = h('dialog', { class: className, 'aria-labelledby': titleId });
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return;
    const { left, top, right, bottom } = dialog.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
  });
  document.body.append(dialog);
  return dialog;
}
