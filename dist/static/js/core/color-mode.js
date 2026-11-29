import { createStore } from './store.js';

const KEY = 'cf_color_mode';
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
const normalize = (mode) => mode === 'light' || mode === 'dark' ? mode : 'system';

function readMode() {
  try {
    return normalize(localStorage.getItem(KEY));
  } catch {
    return 'system';
  }
}

export const colorMode = createStore({ mode: readMode() });

function applyMode() {
  const mode = colorMode.get('mode');
  const theme = mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : mode;
  document.documentElement.dataset.theme = theme;
  for (const sheet of document.querySelectorAll('link[data-code-theme]')) {
    sheet.media = sheet.dataset.codeTheme === theme ? 'all' : 'not all';
  }
}

export function setColorMode(mode) {
  const value = normalize(mode);
  colorMode.set({ mode: value });
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // 存储不可用时，当前标签页里的选择仍然生效。
  }
}

colorMode.on('mode', applyMode);
systemDark.addEventListener('change', applyMode);
window.addEventListener('storage', (event) => {
  if (event.key === KEY || event.key === null) colorMode.set({ mode: readMode() });
});
applyMode();
