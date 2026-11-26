// 极简状态仓库：set 之后只通知“值真的变了”的 key 的订阅者
export function createStore(initial) {
  const state = { ...initial };
  const subs = new Map();

  const notify = (key) => {
    for (const fn of subs.get(key) ?? []) {
      try {
        fn(state[key], state);
      } catch (e) {
        console.error(`[store] ${key} 订阅出错`, e);
      }
    }
  };

  return {
    get: (key) => state[key],
    set(patch) {
      const changed = [];
      for (const [k, v] of Object.entries(patch)) {
        if (state[k] !== v) {
          state[k] = v;
          changed.push(k);
        }
      }
      changed.forEach(notify);
    },
    /** 原地修改了对象/数组之后，手动通知订阅者 */
    touch: notify,
    on(keys, fn) {
      for (const k of [].concat(keys)) {
        if (!subs.has(k)) subs.set(k, new Set());
        subs.get(k).add(fn);
      }
    },
  };
}
