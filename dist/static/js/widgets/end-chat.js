// 聊天页右上角的「结束对话」按钮：AI 在等你回复时出现，文案自带倒计时（如「50:29 结束对话」）。
// 点击后弹出二次确认；确认后通知输入框挂件去发「对话结束」的回复（见 composer.js 里的 chat:end）。
// 倒计时：新汇报弹出页面时开始，回复发出后取消（此时按钮消失），下次汇报重新开始。
import { store, activeThread } from '../core/state.js';
import { bus } from '../core/bus.js';
import { autoEndNote, endButtonLabel } from '../core/thread-state.js';
import { h } from '../core/utils.js';
import { confirmDialog } from './confirm-dialog.js';

export function createEndChatButton() {
  const btn = h('button', { class: 'ch-end hidden', type: 'button', title: '结束这次对话' });

  function render() {
    const text = endButtonLabel(activeThread());
    btn.classList.toggle('hidden', !text);
    if (text && btn.textContent !== text) btn.textContent = text;
  }

  btn.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '结束这次对话？',
      message: '结束后，Cursor 将完成本次对话的计费；之后想继续，需在 Cursor 此对话里发消息重新触发，并另计 1 次计费。',
      note: () => autoEndNote(activeThread()), // 倒计时在弹窗里也每秒走一格
      confirmText: '结束对话',
      cancelText: '不结束',
      danger: true,
    });
    if (ok) bus.emit('chat:end');
  });

  store.on(['threads', 'activeId'], render);
  setInterval(() => {
    const t = activeThread();
    if (t && t.deadlineAt) render(); // 倒计时每秒走一格
  }, 1000);
  render();
  return btn;
}
