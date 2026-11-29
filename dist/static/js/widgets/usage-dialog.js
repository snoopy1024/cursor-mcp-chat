// “Cursor 用量”弹窗：顶部是套餐额度（widgets/usage-quota.js），下面是今天 / 本周 / 本月的 Token 总数和逐条明细（中国时间）。
// 打开时先用浏览器缓存秒出，再请求新数据，只更新有变化的行（见 core/usage-rows.js）。

import { api, cursorUsageRestartHint } from '../core/api.js';
import { icon } from '../core/icons.js';
import { createRowList } from '../core/usage-rows.js';
import { USAGE_RANGES, formatCount, formatPeriod, formatTime, formatTokens } from '../core/usage-ranges.js';
import { h } from '../core/utils.js';
import { mountDialog } from './native-dialog.js';
import { mountUsageQuota } from './usage-quota.js';

const { cursorUsage } = api;
const rangeLabel = (id) => USAGE_RANGES.find((range) => range.id === id)?.label ?? '';
const numberCell = (value, format) => value === null ? '—' : format(value);

function eventRow(event) {
  const model = event.model || '—';
  return h('tr', {},
    h('td', { text: formatTime(event.timestamp) }),
    h('td', { text: model, title: model }),
    h('td', { text: numberCell(event.tokens, formatTokens), title: numberCell(event.tokens, formatCount) }),
    h('td', { text: numberCell(event.requests, formatCount) }),
  );
}

export function mountUsageDialog(account, openSettings) {
  const { cache } = account;
  const dialog = mountDialog('cu-usage-dialog', 'cu-usage-title');

  const period = h('span', { class: 'cu-subtitle', 'aria-live': 'polite' });
  const refresh = h('button', { type: 'button', class: 'cu-icon-button', title: '刷新', 'aria-label': '刷新' }, icon('refresh', 15));
  const rangeButtons = USAGE_RANGES.map(({ id, label }) =>
    h('button', { type: 'button', role: 'radio', class: 'cu-range-option', dataset: { range: id }, text: label }));
  const rangeGroup = h('div', { class: 'cu-range', role: 'radiogroup', 'aria-label': '时间范围' }, rangeButtons);
  const tokenValue = h('strong', { class: 'cu-stat-value' });
  const stat = h('p', { class: 'cu-stat', title: '输入 + 输出 + 缓存读写' }, '总消耗', tokenValue, 'tokens');

  const tableBody = h('tbody');
  const table = h('table', { class: 'cu-table', 'aria-label': 'Cursor 用量明细', hidden: true },
    h('thead', {}, h('tr', {}, ['时间（中国）', '模型', 'Tokens', '请求'].map(text => h('th', { scope: 'col', text })))),
    tableBody);
  const message = h('p', { class: 'cu-list-message', role: 'status' });
  const more = h('button', { type: 'button', class: 'cu-text-button cu-load-more', text: '加载更多', hidden: true });
  const fixToken = h('button', { type: 'button', class: 'cu-text-button cu-load-more', text: '更新 Token', hidden: true });
  const list = h('div', { class: 'cu-scroll', tabindex: '0', 'aria-label': '用量记录列表' }, table, message, more, fixToken);

  const openSettingsFromDialog = () => {
    dialog.close();
    openSettings();
  };

  dialog.append(
    h('header', { class: 'cu-usage-header' },
      h('div', {},
        h('h2', { id: 'cu-usage-title', text: 'Cursor 用量' }),
        // 刷新放在它刷新的内容旁边：日期范围和记录数后面，更新时图标转圈
        h('div', { class: 'cu-meta' }, period, refresh)),
      h('button', { type: 'button', class: 'cu-close', text: '×', 'aria-label': '关闭', onClick: () => dialog.close() }),
    ),
    mountUsageQuota(account, openSettingsFromDialog),
    h('div', { class: 'cu-toolbar' }, rangeGroup, stat),
    list,
  );

  const rows = createRowList(tableBody, eventRow);
  let range = cache.loadRange();
  let meta = null; // 当前范围第一页返回的信息（起止、总数、Token 总数、是否还有下一页…）
  let version = 0; // 切换范围 / 关闭弹窗 / 重新加载后，旧请求的结果直接丢弃
  let refreshing = false; // 正在请求第一页
  let loadingMore = false; // 正在翻页
  let error = null;
  let errorOnFirstPage = false;

  /** Token 总数：优先用服务端统计；统计失败但记录已经全部加载时，退而求其次用已加载的明细相加 */
  function totalTokens() {
    if (typeof meta?.tokens === 'number') return meta.tokens;
    if (meta && !meta.hasMore && rows.events.length) {
      return rows.events.reduce((sum, event) => sum + (event.tokens ?? 0), 0);
    }
    return null;
  }

  /** 连不上本机服务时（没有 status），有缓存就说明当前显示的是旧数据 */
  function errorText() {
    if (!error) return '';
    if (error.status) return error.message;
    return rows.size ? '无法连接到本机服务，显示的是上次保存的数据' : '无法连接到本机服务，请稍后重试';
  }

  function render() {
    const busy = refreshing || loadingMore;
    for (const button of rangeButtons) {
      button.setAttribute('aria-checked', String(button.dataset.range === range));
      button.tabIndex = button.dataset.range === range ? 0 : -1;
    }
    period.textContent = meta ? `${formatPeriod(meta.start, meta.end)} · ${formatCount(meta.total)} 条记录` : '';
    const tokens = totalTokens();
    tokenValue.textContent = tokens !== null ? formatTokens(tokens) : refreshing ? '统计中…' : '—';
    tokenValue.title = tokens !== null ? formatCount(tokens) : '';
    table.hidden = rows.size === 0;
    refresh.disabled = refreshing;
    refresh.setAttribute('aria-busy', String(refreshing));
    more.hidden = busy || (error ? error.status === 401 : !meta?.hasMore);
    more.textContent = error ? '重试' : '加载更多';
    fixToken.hidden = error?.status !== 401;
    message.textContent = errorText() ||
      (busy && rows.size === 0 ? '正在加载…' : meta && rows.size === 0 && !busy ? `${rangeLabel(range)}暂无用量记录` : '');
    message.hidden = !message.textContent;
  }

  const isStale = (token) => token !== version || !dialog.open;

  /** 服务端返回的不是当前范围：说明后台 MCP 服务还是旧版本（不认识 range 参数），别把别的范围的数据显示出来 */
  function checkRange(result) {
    if (result.range !== range) throw Object.assign(new Error(cursorUsageRestartHint), { status: 404 });
  }

  function fail(failure, onFirstPage) {
    error = failure;
    errorOnFirstPage = onFirstPage;
    if (failure.status === 401) account.markTokenExpired(failure);
  }

  /** 请求第一页（同时拿到 Token 总数）。有缓存时界面已经在显示缓存，这里只做增量更新 */
  async function loadFirstPage(fresh = false) {
    const token = ++version;
    refreshing = true;
    loadingMore = false;
    error = null;
    render();
    try {
      const result = await cursorUsage.events({ range, fresh });
      if (isStale(token)) return;
      checkRange(result);
      meta = result;
      rows.replace(result.events);
      cache.saveEvents(result);
    } catch (failure) {
      if (!isStale(token)) fail(failure, true);
    } finally {
      if (!isStale(token)) {
        refreshing = false;
        render();
      }
    }
  }

  async function loadMore() {
    if (refreshing || loadingMore || !meta?.hasMore) return;
    const token = version;
    loadingMore = true;
    error = null;
    render();
    try {
      // 带上第一页的 end，保证翻页期间各页是同一个时间范围；Token 总数沿用第一页的
      const result = await cursorUsage.events({ range, page: meta.page + 1, end: meta.end });
      if (isStale(token)) return;
      checkRange(result);
      meta = { ...result, tokens: meta.tokens };
      rows.append(result.events);
    } catch (failure) {
      if (!isStale(token)) fail(failure, false);
    } finally {
      if (!isStale(token)) {
        loadingMore = false;
        render();
      }
    }
  }

  /** 显示当前范围：有缓存先秒出缓存，再请求新数据 */
  function show({ fresh = false } = {}) {
    const cached = cache.loadEvents(range);
    meta = cached;
    if (cached) rows.replace(cached.events);
    else rows.clear();
    list.scrollTop = 0;
    void loadFirstPage(fresh);
  }

  function selectRange(id) {
    if (id === range) return;
    range = id;
    cache.saveRange(id);
    show();
  }

  for (const button of rangeButtons) button.addEventListener('click', () => selectRange(button.dataset.range));
  // 单选按钮组：方向键切换范围
  rangeGroup.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = USAGE_RANGES.findIndex(({ id }) => id === range);
    const next = USAGE_RANGES[(index + step + USAGE_RANGES.length) % USAGE_RANGES.length];
    selectRange(next.id);
    rangeButtons[USAGE_RANGES.indexOf(next)].focus();
  });

  fixToken.addEventListener('click', openSettingsFromDialog);
  more.addEventListener('click', () => void (error && errorOnFirstPage ? loadFirstPage() : loadMore()));
  refresh.addEventListener('click', () => {
    void account.refreshQuota({ fresh: true });
    void loadFirstPage(true);
  });
  list.addEventListener('scroll', () => {
    if (!error && list.scrollHeight - list.scrollTop - list.clientHeight < 100) void loadMore();
  }, { passive: true });
  dialog.addEventListener('close', () => {
    version++;
    refreshing = false;
    loadingMore = false;
  });

  return {
    open() {
      if (!dialog.open) dialog.showModal();
      show();
    },
  };
}
