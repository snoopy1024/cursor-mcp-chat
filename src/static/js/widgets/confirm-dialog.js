// 通用二次确认弹窗（替代浏览器自带的 confirm）：confirmDialog({...}) 返回 Promise<boolean>
// 点遮罩 / 按 Esc / 点取消 -> false；点确认 -> true。默认焦点在「取消」上，防止误按 Enter 就确认了危险操作
import { h } from '../core/utils.js';

let opening = null; // 同一时间只开一个

/**
 * note：正文下面另起一行的小字补充；传函数则弹窗开着时每秒重新取一次（用来放倒计时），返回空字符串就不显示
 * @param {{ title: string, message?: string, note?: string | (() => string), confirmText?: string, cancelText?: string, danger?: boolean }} opts
 * @returns {Promise<boolean>}
 */
export function confirmDialog({ title, message = '', note = '', confirmText = '确定', cancelText = '取消', danger = false }) {
  if (opening) return opening;

  const opener = document.activeElement;
  const cancelBtn = h('button', { class: 'dlg-btn', type: 'button', text: cancelText });
  const okBtn = h('button', { class: `dlg-btn primary${danger ? ' danger' : ''}`, type: 'button', text: confirmText });
  const noteEl = h('div', { class: 'dlg-note hidden' });
  const panel = h(
    'div',
    { class: 'dlg', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'dlg-title', text: title }),
    message ? h('div', { class: 'dlg-msg', text: message }) : null,
    noteEl,
    h('div', { class: 'dlg-actions' }, cancelBtn, okBtn)
  );
  const overlay = h('div', { class: 'dlg-overlay' }, panel);

  const renderNote = () => {
    const text = typeof note === 'function' ? note() : note;
    noteEl.classList.toggle('hidden', !text);
    if (noteEl.textContent !== text) noteEl.textContent = text;
  };
  renderNote();
  const noteTimer = typeof note === 'function' ? setInterval(renderNote, 1000) : 0;

  opening = new Promise((resolve) => {
    function close(result) {
      clearInterval(noteTimer);
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      opening = null;
      if (opener && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
      resolve(result);
    }

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(false);
      } else if (e.key === 'Tab') {
        // 焦点只在两个按钮之间转
        e.preventDefault();
        (document.activeElement === cancelBtn ? okBtn : cancelBtn).focus();
      }
    }

    cancelBtn.addEventListener('click', () => close(false));
    okBtn.addEventListener('click', () => close(true));
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) close(false);
    });
    document.addEventListener('keydown', onKey, true);

    document.body.append(overlay);
    cancelBtn.focus({ preventScroll: true });
  });
  return opening;
}
