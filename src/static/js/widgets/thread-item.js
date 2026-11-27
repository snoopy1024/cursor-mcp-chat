// 对话列表里的一行：标题（可就地改名）+ 右侧剩余时间 + 状态（转圈 / 绿点）+ 悬停时取代它们的「⋯」菜单
import { icon } from '../core/icons.js';
import { h, fmtCountdown } from '../core/utils.js';
import { rowIndicator } from '../core/thread-state.js';
import { openMenu } from './thread-menu.js';

/** 剩余不到这么久就提醒（变橙色） */
const URGENT_MS = 5 * 60 * 1000;

/** 刷新一个倒计时元素（data-deadline 是熔断时刻的毫秒时间戳） */
export function updateCountdown(el) {
  const deadline = Number(el.dataset.deadline);
  if (!deadline) return;
  const left = deadline - Date.now();
  const text = fmtCountdown(left);
  el.textContent = text;
  el.classList.toggle('urgent', left < URGENT_MS);
  el.title = `你一直没回复的话，这个对话将在 ${text} 后被结束`;
}

/** 就地改名的输入框：回车 / 失去焦点保存，Esc 取消 */
function renameInput(title, onDone) {
  const input = h('input', {
    class: 'tl-rename',
    type: 'text',
    value: title,
    maxlength: '60',
    'aria-label': '对话标题',
    spellcheck: 'false',
  });
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const next = input.value.replace(/\s+/g, ' ').trim();
    onDone(save && next && next !== title ? next : null);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return; // 输入法选字时的回车不算提交
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
  // 等元素插进页面后再聚焦并全选
  queueMicrotask(() => {
    input.focus();
    input.select();
  });
  return input;
}

/**
 * o: {
 *   state: 'running' | 'result' | 'idle'   运行状态
 *   active, unread, renaming               是否当前打开 / 有新汇报还没看 / 正在改名
 * 右侧：倒计时（有结果的对话始终显示）+ 它右边的绿点（有新汇报、还没点进去看；看过就消失）或转圈（AI 运行中）。
 * 绿点 / 转圈不存在时不渲染、不占位，倒计时自动靠右。鼠标放上去它们都消失，换成「⋯」更多入口。没有红点。
 *   onSelect()  onRenameStart()  onRenameEnd(newTitleOrNull)  onDelete()
 * }
 */
export function buildThreadItem(t, o) {
  const kind = rowIndicator(o.state, o.unread && !o.renaming);
  const indicator =
    kind === 'running'
      ? h('span', { class: 'tl-spin', title: 'AI 正在运行' })
      : kind === 'new'
        ? h('span', { class: 'tl-done', title: '有新汇报，等你回复' })
        : null;

  // 只有 AI 在等你回复、且服务端给了熔断时刻时才显示倒计时
  let time = null;
  if (o.state === 'result' && t.deadlineAt) {
    time = h('span', { class: 'tl-time', dataset: { deadline: String(t.deadlineAt) } });
    updateCountdown(time);
  }

  const more = h('button', { class: 'tl-more', type: 'button', title: '更多操作', 'aria-label': '更多操作' }, icon('more', 18));
  more.addEventListener('click', (e) => {
    e.stopPropagation();
    openMenu(more, [
      { label: '重命名', icon: 'pencil', onClick: o.onRenameStart },
      { label: '删除', icon: 'trash', danger: true, onClick: o.onDelete },
    ]);
  });

  const item = h(
    'div',
    {
      class: `tl-item ${o.state}${o.active ? ' active' : ''}${o.renaming ? ' renaming' : ''}`,
      dataset: { id: t.id },
      title: o.renaming ? null : t.preview || t.title,
    },
    o.renaming ? renameInput(t.title, o.onRenameEnd) : h('div', { class: 'tl-title', text: t.title }),
    time,
    indicator ? h('span', { class: 'tl-state' }, indicator) : null,
    o.renaming ? null : more
  );
  if (!o.renaming) item.addEventListener('click', o.onSelect);
  return item;
}
