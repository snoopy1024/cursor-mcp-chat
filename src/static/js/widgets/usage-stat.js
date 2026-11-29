// “Cursor 用量”弹窗工具栏右侧的汇总：6 次 · 5768万 Tokens。
// 次数和 Token 是同一块区域、同样的字体；数据没到时只显示一个占位，不拼出半截句子。

import { formatCount, formatTokens } from '../core/usage-ranges.js';
import { h } from '../core/utils.js';

export function createUsageStat() {
  const count = h('strong', { class: 'cu-stat-value' });
  const countUnit = h('span', { class: 'cu-stat-unit', text: '次' });
  const separator = h('span', { class: 'cu-stat-separator', 'aria-hidden': 'true', text: '·' });
  const tokens = h('strong', { class: 'cu-stat-value' });
  const tokensUnit = h('span', { class: 'cu-stat-unit', text: 'Tokens' });
  const element = h('p', { class: 'cu-stat', title: 'Tokens = 输入 + 输出 + 缓存读写', 'aria-live': 'polite' },
    count, countUnit, separator, tokens, tokensUnit);

  /**
   * @param {{ total: number | null, tokens: number | null, pending: boolean }} state
   *   total：这个范围一共多少条请求；tokens：Token 总数（算不出来是 null）；pending：正在请求数据
   */
  function update({ total, tokens: tokenTotal, pending }) {
    const hasCount = typeof total === 'number';
    const hasTokens = typeof tokenTotal === 'number';

    for (const part of [count, countUnit, separator]) part.hidden = !hasCount;
    tokensUnit.hidden = !hasTokens;
    element.dataset.empty = String(!hasTokens);

    count.textContent = hasCount ? formatCount(total) : '';
    tokens.textContent = hasTokens ? formatTokens(tokenTotal) : pending ? '统计中…' : '—';
    tokens.title = hasTokens ? formatCount(tokenTotal) : '';
  }

  update({ total: null, tokens: null, pending: false });
  return { element, update };
}
