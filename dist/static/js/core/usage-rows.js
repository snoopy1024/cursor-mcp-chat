// 用量明细表的行管理：新数据到来时只改动变化的行（新增 / 删除 / 挪位置），没变的行原样保留，
// 这样先用缓存秒出、再用服务端新数据“增量更新”时，界面不会整张表重画、滚动位置和选中文字也不会丢。

const eventKey = (event) => `${event.timestamp}|${event.model}|${event.tokens}|${event.requests}`;

export function createRowList(parent, render) {
  let rows = new Map(); // key → 行元素（按展示顺序）
  let shown = [];

  /** 去掉重复项（翻页期间有新记录插入时，页与页的边界可能出现同一条） */
  function unique(events) {
    const seen = new Set();
    return events.filter((event) => {
      const key = eventKey(event);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  return {
    /** 整页替换成 events：复用已有的行，只创建新增的，只删除不在新数据里的 */
    replace(events) {
      shown = unique(events);
      const next = new Map();
      shown.forEach((event, index) => {
        const key = eventKey(event);
        const row = rows.get(key) ?? render(event);
        next.set(key, row);
        if (parent.children[index] !== row) parent.insertBefore(row, parent.children[index] ?? null);
      });
      for (const [key, row] of rows) if (!next.has(key)) row.remove();
      rows = next;
    },
    /** 翻页加载的后续记录：追加到末尾 */
    append(events) {
      const known = new Set(rows.keys());
      const added = unique(events).filter((event) => !known.has(eventKey(event)));
      for (const event of added) {
        const row = render(event);
        rows.set(eventKey(event), row);
        parent.append(row);
      }
      shown = [...shown, ...added];
    },
    clear() {
      parent.replaceChildren();
      rows = new Map();
      shown = [];
    },
    get events() {
      return shown;
    },
    get size() {
      return shown.length;
    },
  };
}
