// 新消息提醒：提示音、系统通知、标签页标题计数、后台重复提醒
import { store } from '../core/state.js';

const BASE_TITLE = 'Cursor Feedback';
const REPEAT_RING_MS = 30000;

let audioCtx = null;

function beep(freqs = [880, 1175], dur = 0.16) {
  if (!store.get('soundOn')) return;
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
  return store.get('threads').filter((t) => t.status === 'waiting').length;
}

let everConnected = false;

function refreshTitle() {
  // 断线的页面里「等你回复」是过期状态，不能再显示计数，也方便一眼认出已经失效的旧标签页。
  // 只有「连上过又断了」才算断线；刚加载还没连上的瞬间不要闪「已断开」。
  const connected = store.get('connected');
  if (connected) everConnected = true;
  if (!connected) {
    if (everConnected) document.title = `已断开 · ${BASE_TITLE}`;
    return;
  }
  const n = waitingCount();
  document.title = n ? `(${n}) 等你回复 · ${BASE_TITLE}` : BASE_TITLE;
}

export function initNotify() {
  store.on(['threads', 'connected'], refreshTitle);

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

  // 页面在后台、AI 又在等你时，隔一会儿再提醒一次。
  // 必须是连着服务器的页面才提醒：断线页面的 waiting 状态是过期的，不判断的话会一直响下去。
  setInterval(() => {
    if (store.get('connected') && (document.hidden || !document.hasFocus()) && waitingCount() > 0) {
      beep([740, 988]);
    }
  }, REPEAT_RING_MS);
}

export function notifyNewReport(thread, message) {
  beep();
  if ('Notification' in window && Notification.permission === 'granted') {
    const body = (message.text || '').replace(/[#>*`]/g, '').slice(0, 120);
    const n = new Notification(`AI 等你回复 · ${thread.title}`, { body, tag: thread.id });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  }
}
