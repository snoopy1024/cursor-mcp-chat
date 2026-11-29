// 侧栏顶部：品牌行（logo + MCP-CHAT + 连接状态）和下面的 Cursor 额度一行。没有卡片，底部一条通栏分隔线。

import { store } from '../core/state.js';
import { h } from '../core/utils.js';
import { mountCursorUsage } from './cursor-usage.js';

/**
 * @param {HTMLElement} root 顶部的容器
 * @param {ReturnType<import('../core/cursor-account.js').createCursorAccount>} account Cursor 账号状态（侧栏共用）
 * @param {() => void} openSettings 额度读不出来时（没配置 / 登录失效）打开设置
 */
export function mountSidebarHeader(root, account, openSettings) {
  const conn = h('span', { class: 'sh-conn' }, h('i'), h('span'));
  const brand = h('div', { class: 'sh-brand' },
    h('span', { class: 'sh-logo', 'aria-hidden': 'true' }),
    h('div', { class: 'sh-name', text: 'MCP-CHAT' }),
    conn);

  const usage = h('div', { class: 'cu-sidebar' });
  mountCursorUsage(usage, account, openSettings);
  root.append(brand, usage);

  function renderConnection() {
    const on = store.get('connected');
    conn.classList.toggle('off', !on);
    conn.title = on ? '已连接到服务' : '连接中断，正在重连…';
    conn.lastChild.textContent = on ? '已连接' : '重连中…';
  }

  store.on('connected', renderConnection);
  renderConnection();
}
