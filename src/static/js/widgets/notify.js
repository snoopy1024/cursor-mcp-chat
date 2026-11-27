// 新回复提醒：标签页标题计数、标签页闪烁、新回复到达时的一次性提示音、系统通知
//
// 规则：
//  - 标题：没有待回复的对话 = 「FeedBack」；有 N 个对话在等你 = 「FeedBack · N」
//  - 某个对话的新汇报走到网页端时，响一次提示音（不重复提醒）
//  - 页面不在前台时，标签页标题 + 图标闪烁；回到这个标签页、没有待回复、或与服务器断线时停止
import { store } from '../core/state.js';
import { presence } from '../core/thread-state.js';

const BASE_TITLE = 'FeedBack';
const FLASH_MS = 1000;
/** 汇报消息和对话状态是两条独立推送，到达顺序不固定；等状态跟上的最长时间 */
const WANT_TTL_MS = 5000;
const ICON_NORMAL = '/img/favicon.svg';
const ICON_ALERT = '/img/favicon-alert.svg';

let audioCtx = null;
let everConnected = false;
let wantFlash = false; // 有新汇报还没被用户看到
let wantAt = 0;
let flashTimer = null;
let flashOn = false;

function beep(freqs = [880, 1175], dur = 0.16) {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    freqs.forEach((f, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const t0 = audioCtx.currentTime + i * (dur + 0.04);
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    });
  } catch {
    // 浏览器不允许播放时忽略
  }
}

function waitingCount() {
  // AI 已经不在等的（被中止 / 对话被关）不算“待回复”
  return store.get('threads').filter((t) => presence(t) === 'result').length;
}

/** 页面此刻是否正被用户看着 */
function isActive() {
  return !document.hidden && document.hasFocus();
}

function setIcon(href) {
  const link = document.querySelector('link[rel="icon"]');
  if (link && link.getAttribute('href') !== href) link.setAttribute('href', href);
}

function normalTitle() {
  const n = waitingCount();
  return n ? `${BASE_TITLE} · ${n}` : BASE_TITLE;
}

function renderTitle() {
  // 断线的页面里「等你回复」是过期状态，不能再显示计数，也方便一眼认出已经失效的旧标签页。
  // 只有「连上过又断了」才算断线；刚加载还没连上的瞬间不要闪「已断开」。
  if (!store.get('connected')) {
    if (everConnected) document.title = `已断开 · ${BASE_TITLE}`;
    return;
  }
  document.title = flashTimer && flashOn ? `● 新回复 · ${waitingCount()}` : normalTitle();
}

function stopTimer() {
  if (!flashTimer) return;
  clearInterval(flashTimer);
  flashTimer = null;
  flashOn = false;
  setIcon(ICON_NORMAL);
}

function tick() {
  flashOn = !flashOn;
  setIcon(flashOn ? ICON_ALERT : ICON_NORMAL);
  renderTitle();
}

/** 根据当前状态决定要不要闪烁，并刷新标题 */
function sync() {
  if (store.get('connected')) everConnected = true;
  const connected = store.get('connected');
  const n = waitingCount();

  if (isActive() || !store.get('soundOn') || !connected) wantFlash = false;
  else if (wantFlash && !n && flashTimer) wantFlash = false; // 闪烁中，待回复都处理完了
  else if (wantFlash && !n && Date.now() - wantAt > WANT_TTL_MS) wantFlash = false; // 状态一直没跟上，放弃

  if (wantFlash && n > 0) {
    if (!flashTimer) {
      flashTimer = setInterval(tick, FLASH_MS);
      tick();
      return;
    }
  } else {
    stopTimer();
  }
  renderTitle();
}

export function initNotify() {
  store.on(['threads', 'connected', 'soundOn'], sync);

  // 用户回到这个标签页就算看到了：停止闪烁
  window.addEventListener('focus', sync);
  document.addEventListener('visibilitychange', sync);

  // 浏览器要求用户手势后才能出声 / 申请通知权限
  const unlock = () => {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    document.removeEventListener('pointerdown', unlock);
    document.removeEventListener('keydown', unlock);
  };
  document.addEventListener('pointerdown', unlock);
  document.addEventListener('keydown', unlock);
}

/** 某个对话有新汇报、且用户没在看它时调用：只响一次，并让标签页闪烁到被看见为止 */
export function notifyNewReport(thread, message) {
  if (store.get('soundOn')) beep();
  if (!isActive()) {
    wantFlash = true;
    wantAt = Date.now();
    sync();
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    const body = (message.text || '').replace(/[#>*`]/g, '').slice(0, 120);
    const n = new Notification(`AI 等你回复 · ${thread.title}`, { body, tag: thread.id });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  }
}
