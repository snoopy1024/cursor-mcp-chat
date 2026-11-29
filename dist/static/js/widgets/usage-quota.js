// “Cursor 用量”弹窗顶部的套餐额度面板：已用 / 总额、剩余、重置日期和一条进度条。
// 额度数据来自 account.state（页面每分钟刷新一次，弹窗里点刷新会立刻重取），这里只负责显示。
// 面板高度固定：读取中、失败、有数据三种状态下弹窗不会跳动。

import { describeQuota } from '../core/usage-quota.js';
import { h } from '../core/utils.js';

const PLACEHOLDER = '—';

/** @returns {HTMLElement} 额度面板；调用方把它放进弹窗即可 */
export function mountUsageQuota(account, openSettings) {
  const reset = h('span', { class: 'cu-quota-reset' });
  const used = h('strong', { class: 'cu-quota-used' });
  const limit = h('span', { class: 'cu-quota-limit' });
  const remaining = h('span', { class: 'cu-quota-remaining' });
  const fixToken = h('button', { type: 'button', class: 'cu-text-button cu-quota-action', text: '更新 Token', hidden: true });
  const fill = h('span', { class: 'cu-quota-fill' });
  const bar = h('div', { class: 'cu-quota-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);

  const root = h('section', { class: 'cu-quota', 'aria-label': '套餐额度' },
    h('div', { class: 'cu-quota-head' }, h('span', { class: 'cu-quota-title', text: '套餐额度' }), reset),
    h('div', { class: 'cu-quota-main' },
      h('p', { class: 'cu-quota-amount' }, used, limit),
      remaining, fixToken),
    bar,
  );

  /** 没有额度数据时右侧显示的原因 */
  function unavailableText() {
    const { status } = account.state.get('error') ?? {};
    if (status === 401) return '登录已失效';
    if (status === 404) return '重启 MCP 后可用';
    if (account.state.get('error')) return '暂时无法获取额度';
    return account.state.get('configured') === null ? '正在读取…' : '正在获取额度…';
  }

  function render() {
    const view = describeQuota(account.state.get('quota'));
    root.dataset.level = view?.level ?? 'none';
    root.dataset.state = view ? 'ready' : 'empty';
    used.textContent = view?.used ?? PLACEHOLDER;
    limit.textContent = view?.limit ?? '';
    reset.textContent = view?.reset ?? '';
    remaining.textContent = view?.remaining ?? unavailableText();
    fixToken.hidden = view !== null || account.state.get('error')?.status !== 401;
    fill.style.width = `${view?.percent ?? 0}%`;
    if (view) {
      bar.setAttribute('aria-valuenow', String(Math.round(view.percent)));
      bar.setAttribute('aria-valuetext', view.label);
    } else {
      bar.removeAttribute('aria-valuenow');
      bar.removeAttribute('aria-valuetext');
    }
  }

  fixToken.addEventListener('click', openSettings);
  account.state.on(['quota', 'error', 'configured'], render);
  render();
  return root;
}
