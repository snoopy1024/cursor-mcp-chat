// 消息流的末尾（永远在最后一条消息下面）：
//   ① 发送中 / 发送失败的气泡（见 core/outbox.js）
//   ② “[Cursor 图标] 执行中 · 用时 47 秒”：AI 还没返回结果时，秒数每秒增加，图标和文字有一道高光从左扫到右
import { store, activeThread } from '../core/state.js';
import { outbox } from '../core/outbox.js';
import { presence } from '../core/thread-state.js';
import { runStart } from '../core/turn.js';
import { h, fmtElapsed } from '../core/utils.js';
import { createPendingEl } from './message-bubble.js';

/**
 * @param root        挂载容器
 * @param keepBottom  (change, force?) 执行 change 改动 DOM；用户本来就停在底部（或 force）时，改完自动滚到底
 */
export function mountChatTail(root, keepBottom) {
  const pend = h('div', { class: 'tail-pend' });
  const wkLogo = h('span', { class: 'wk-logo shimmer-fill', 'aria-hidden': 'true' });
  const wkText = h('span', { class: 'shimmer' });
  const wk = h('div', { class: 'wk hidden', role: 'status', 'aria-live': 'off' }, wkLogo, wkText);
  root.append(pend, wk);

  let pendCount = 0;
  let working = false;

  function renderPending() {
    const id = store.get('activeId');
    const items = id ? outbox.list(id) : [];
    const grew = items.length > pendCount; // 用户刚点了发送：不管滚到哪，都带回底部
    pendCount = items.length;
    keepBottom(() => pend.replaceChildren(...items.map(createPendingEl)), grew);
  }

  // 只有“AI 确实在跑”才显示：和左侧列表的转圈用同一个判断（超过 30 分钟没动静就当它停了）
  function renderWorking() {
    const t = activeThread();
    const running = !!t && presence(t) === 'running';
    if (running) {
      const start = runStart(store.get('messages')[t.id] || [], t);
      wkText.textContent = `执行中 · 用时 ${fmtElapsed(Date.now() - start)}`;
    }
    if (running === working) return;
    working = running;
    keepBottom(() => wk.classList.toggle('hidden', !running));
  }

  outbox.onChange(renderPending);
  store.on('activeId', renderPending);
  store.on(['threads', 'activeId', 'messages'], renderWorking);
  setInterval(renderWorking, 1000); // 秒数走字；同时让“超过 30 分钟没动静”的状态及时消失

  renderPending();
  renderWorking();
}
