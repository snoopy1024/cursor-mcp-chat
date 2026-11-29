import { colorMode, setColorMode } from '../core/color-mode.js';
import { cursorUsageRestartHint } from '../core/api.js';
import { icon } from '../core/icons.js';
import { store } from '../core/state.js';
import { h } from '../core/utils.js';
import { mountDialog } from './native-dialog.js';

function section(title, content) {
  return h('section', { class: 'settings-section' }, h('h3', { text: title }), content);
}

export function mountSettings(account, setSound) {
  const dialog = mountDialog('settings-dialog', 'settings-title');
  const close = h('button', {
    class: 'settings-close', type: 'button', 'aria-label': '关闭设置', autofocus: true,
    onClick: () => dialog.close(),
  }, icon('close', 18));

  const modes = [
    ['system', '跟随系统'],
    ['light', '浅色'],
    ['dark', '深色'],
  ];
  const modeControl = h('fieldset', { class: 'settings-modes', 'aria-labelledby': 'settings-color-label' });
  const modeInputs = modes.map(([value, name]) => {
    const input = h('input', { type: 'radio', name: 'settings-color-mode', value });
    input.addEventListener('change', () => { if (input.checked) setColorMode(value); });
    modeControl.append(h('label', {}, input, h('span', { text: name })));
    return input;
  });
  function syncColorMode() {
    for (const input of modeInputs) input.checked = input.value === colorMode.get('mode');
  }
  colorMode.on('mode', syncColorMode);
  syncColorMode();

  const sound = h('input', {
    type: 'checkbox', role: 'switch', id: 'settings-sound', 'aria-describedby': 'settings-sound-hint',
  });
  sound.addEventListener('change', () => setSound(sound.checked));
  sound.checked = store.get('soundOn');
  store.on('soundOn', (enabled) => { sound.checked = enabled; });

  const accountHint = h('p', { class: 'settings-hint' });
  const accountStatus = h('span', { class: 'settings-status', role: 'status' });
  const manage = h('button', {
    class: 'settings-button', type: 'button', 'aria-controls': 'settings-token-form', 'aria-expanded': 'false',
  });
  const token = h('input', {
    id: 'settings-token', class: 'settings-token', type: 'password', autocomplete: 'off', spellcheck: 'false',
    required: true, maxlength: '8220', placeholder: '粘贴 Token', 'aria-describedby': 'settings-token-hint',
  });
  const errorMessage = h('p', { class: 'settings-error', role: 'status', hidden: true });
  const save = h('button', { class: 'settings-button primary', type: 'submit', text: '验证并保存' });
  const cancel = h('button', { class: 'settings-button', type: 'button', text: '取消' });
  const remove = h('button', { class: 'settings-remove', type: 'button', text: '移除 Token' });
  const form = h('form', { class: 'settings-token-form', id: 'settings-token-form', method: 'post', hidden: true },
    h('label', { for: 'settings-token', class: 'settings-label', text: 'WorkosCursorSessionToken' }),
    token,
    h('p', { class: 'settings-hint', id: 'settings-token-hint', text: '在 cursor.com 的开发者工具 → Application → Cookies 中复制同名值。' }),
    errorMessage,
    h('div', { class: 'settings-token-actions' }, remove, cancel, save),
  );

  dialog.append(
    h('header', { class: 'settings-header' }, h('h2', { id: 'settings-title', text: '设置' }), close),
    h('div', { class: 'settings-content' },
      section('外观', h('div', { class: 'settings-card settings-row settings-color-row' },
        h('span', { class: 'settings-label', id: 'settings-color-label', text: '颜色模式' }), modeControl)),
      section('通知', h('div', { class: 'settings-card settings-row' },
        h('div', { class: 'settings-copy' },
          h('label', { class: 'settings-label', for: 'settings-sound', text: '标签页声音通知' }),
          h('p', { class: 'settings-hint', id: 'settings-sound-hint', text: '有新回复时播放提示音，后台标签页会闪烁。' }),
        ), sound)),
      section('Cursor 账号', h('div', { class: 'settings-card' },
        h('div', { class: 'settings-row settings-account-row' },
          h('div', { class: 'settings-copy' }, h('span', { class: 'settings-label', text: 'Cursor Token' }), accountHint),
          h('div', { class: 'settings-account-actions' }, accountStatus, manage),
        ), form)),
    ),
  );

  function setError(message = '') {
    errorMessage.textContent = message;
    errorMessage.hidden = !message;
  }

  function setEditor(open, restoreFocus = true) {
    form.hidden = !open;
    manage.setAttribute('aria-expanded', String(open));
    setError();
    if (open) token.focus();
    else {
      token.value = '';
      if (restoreFocus) manage.focus();
    }
  }

  function renderAccount() {
    const { state } = account;
    const configured = state.get('configured');
    const localOnly = state.get('localOnly');
    const error = state.get('error');
    const expired = error?.status === 401;
    const needsRestart = error?.status === 404;
    accountHint.textContent = localOnly ? '在本机页面管理 Token。' :
      needsRestart ? cursorUsageRestartHint : '用于查看套餐额度和用量明细。';
    accountStatus.textContent = localOnly ? '仅限本机' : needsRestart ? '待重启' : expired ? '已失效' : configured ? '已配置' :
      error ? '暂不可用' : configured === null ? '读取中' : '未配置';
    accountStatus.dataset.state = expired || needsRestart ? 'expired' : configured ? 'connected' : 'idle';
    manage.textContent = configured ? '更换 Token' : '添加 Token';
    manage.hidden = localOnly || needsRestart;
    if (!form.hidden && manage.hidden) setEditor(false, false);
    remove.hidden = !configured;
  }

  account.state.on(['configured', 'localOnly', 'error'], renderAccount);
  renderAccount();

  const tokenControls = [manage, save, remove, cancel, token];
  async function changeToken(action, saving) {
    if (save.disabled) return;
    for (const control of tokenControls) control.disabled = true;
    save.textContent = saving ? '正在验证…' : '验证并保存';
    remove.textContent = saving ? '移除 Token' : '正在移除…';
    setError();
    try {
      await action();
      setEditor(false, false);
    } catch (error) {
      setError(error.message);
    } finally {
      for (const control of tokenControls) control.disabled = false;
      save.textContent = '验证并保存';
      remove.textContent = '移除 Token';
      if (dialog.open) (form.hidden ? manage : token).focus();
    }
  }

  manage.addEventListener('click', () => setEditor(form.hidden));
  cancel.addEventListener('click', () => setEditor(false));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = token.value.trim();
    if (!value) {
      setError('请粘贴 Token。');
      return;
    }
    void changeToken(() => account.saveToken(value), true);
  });
  remove.addEventListener('click', () => void changeToken(account.removeToken, false));
  dialog.addEventListener('close', () => { if (!dialog.open) setEditor(false, false); });

  return {
    /**
     * focusAccount：从“Cursor 额度”那一行进来，是为了配置 Token。
     * 没配置 / 登录已失效时直接展开 Token 输入框并聚焦，用户粘贴就行；已配置时只把焦点放在“更换 Token”上。
     */
    open(focusAccount = false) {
      if (!dialog.open) {
        setEditor(false, false);
        dialog.showModal();
      }
      if (!focusAccount || manage.hidden) return;
      // configured 为 null 表示还在读取，不能当成“没配置”
      const needsToken = account.state.get('configured') === false || account.state.get('error')?.status === 401;
      if (needsToken) setEditor(true);
      else manage.focus();
    },
  };
}
