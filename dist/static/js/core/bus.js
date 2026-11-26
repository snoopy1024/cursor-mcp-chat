// 极简事件总线：控制器发事件，各个小挂件各自订阅
const listeners = new Map();

export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
    return () => listeners.get(evt)?.delete(fn);
  },
  emit(evt, payload) {
    for (const fn of listeners.get(evt) ?? []) {
      try {
        fn(payload);
      } catch (e) {
        console.error(`[bus] ${evt} 处理出错`, e);
      }
    }
  },
};
