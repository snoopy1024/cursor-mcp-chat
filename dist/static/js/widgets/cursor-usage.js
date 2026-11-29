import { formatCount } from '../core/usage-ranges.js';
import { h } from '../core/utils.js';
import { mountUsageDialog } from './usage-dialog.js';

/** 侧栏顶部的 Cursor 额度一行：标题 + 已用 / 总额 + 进度条；点击打开“用量”弹窗（未配置账号时打开设置） */
export function mountCursorUsage(root, account, openSettings) {
  const label = h('span', { class: 'cu-card-label', text: 'Cursor 额度' });
  const metric = h('span', { class: 'cu-card-metric' });
  const progress = h('progress', { class: 'cu-meter', max: '100', value: '0', 'aria-hidden': 'true' });
  const meta = h('span', { class: 'cu-card-meta' });
  const card = h('button', { type: 'button', class: 'cu-card', 'aria-haspopup': 'dialog' },
    h('span', { class: 'cu-card-heading' }, label, metric, h('span', { class: 'cu-chevron', text: '›', 'aria-hidden': 'true' })),
    progress,
    meta,
  );
  root.append(card);

  const usageDialog = mountUsageDialog(account, openSettings);

  function renderCard() {
    const { state } = account;
    const configured = state.get('configured');
    const quota = state.get('quota');
    const quotaError = state.get('error');
    root.hidden = state.get('localOnly');
    label.textContent = quota?.unit === 'percent' ? 'Cursor 套餐用量' : 'Cursor 额度';
    progress.hidden = !quota;
    progress.value = quota ? Math.min(100, quota.used / quota.limit * 100) : 0;
    metric.textContent = quota?.unit === 'requests' ? `${formatCount(quota.used)} / ${formatCount(quota.limit)}` :
      quota?.unit === 'percent' ? `${formatCount(quota.used)}%` : '';
    // 有额度数据时进度条下面不再放字（剩余、重置日期在弹窗里看）；没有数据时才用这一行说明原因
    meta.textContent = quotaError?.status === 401 ? '登录已失效 · 更新 Token' :
      quotaError?.status === 404 ? '重启 MCP 后可用' : quotaError && !quota ? '暂时无法获取用量' :
      quota ? '' :
      configured === null ? '正在读取…' : configured ? '查看用量' : '点击添加 Token，查看额度和用量';
    meta.hidden = !meta.textContent;
  }

  card.addEventListener('click', () => {
    if (!account.state.get('configured') || account.state.get('error')?.status === 401) return openSettings();
    usageDialog.open();
  });

  account.state.on(['configured', 'localOnly', 'quota', 'error'], renderCard);
  renderCard();
}
