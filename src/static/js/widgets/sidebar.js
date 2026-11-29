// 左侧栏，从上到下分三段，段与段之间是通栏分隔线，都不是卡片：
//   顶部 = logo + MCP-CHAT + 连接状态 + Cursor 额度（sidebar-header.js）
//   中间 = “最近”对话列表，占满剩下的高度，自己滚动（thread-list.js）
//   底部 = 设置入口，固定在最下面（sidebar-footer.js）
// Cursor 账号状态和设置弹窗由这里创建，顶部（额度）和底部（设置）共用。

import { createCursorAccount } from '../core/cursor-account.js';
import { mountSettings } from './settings.js';
import { mountSidebarFooter } from './sidebar-footer.js';
import { mountSidebarHeader } from './sidebar-header.js';
import { mountThreadList } from './thread-list.js';
import { h } from '../core/utils.js';

/** @param {HTMLElement} root 侧栏容器；ctx 用到 setSound（设置里的声音开关）和对话操作 */
export function mountSidebar(root, ctx) {
  const account = createCursorAccount();
  const settings = mountSettings(account, ctx.setSound);

  const header = h('header', { class: 'sh' });
  const footer = h('footer', { class: 'sf' });
  mountSidebarHeader(header, account, () => settings.open(true));
  mountSidebarFooter(footer, () => settings.open());

  // 对话列表自己把列表区挂到 root 上，所以夹在顶部和底部之间依次挂
  root.append(header);
  mountThreadList(root, ctx);
  root.append(footer);
}
