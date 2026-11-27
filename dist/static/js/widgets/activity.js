// 用户活动上报：页面上有任何操作就告诉服务端，重置「无人操作」熔断计时。
// 服务端从汇报弹出页面起计时，用户在网页上一小时都没有任何操作才会结束对话。

// pointerdown/keydown/wheel/touchstart 是明确的输入；mousemove/scroll 表示人还在电脑前。
// scroll 不冒泡，所以监听时要用 capture 才能收到任意区域的滚动。
const EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove', 'scroll'];

// 连续活动最多每隔这么久上报一次，避免鼠标一动就刷一条消息
const REPORT_INTERVAL_MS = 15000;

export function initActivityPing(report) {
  let last = 0;
  const onActivity = () => {
    const now = Date.now();
    if (now - last < REPORT_INTERVAL_MS) return;
    last = now;
    report();
  };
  EVENTS.forEach((type) => document.addEventListener(type, onActivity, { passive: true, capture: true }));
}
