// 侧栏底部：设置入口，固定在最下面，上面一条通栏分隔线。

import { icon } from '../core/icons.js';
import { h } from '../core/utils.js';

/** @param {HTMLElement} root 底部的容器；openSettings 点击后打开设置弹窗 */
export function mountSidebarFooter(root, openSettings) {
  root.append(h('button', {
    type: 'button', class: 'sf-settings', 'aria-haspopup': 'dialog', onClick: openSettings,
  }, icon('settings', 16), h('span', { class: 'sf-label', text: '设置' }), h('span', { class: 'sf-chevron', text: '›', 'aria-hidden': 'true' })));
}
