/** 用量明细表的行管理：新数据来时只动变化的行，没变的行原样保留。 */
import { createRowList } from '../static/js/core/usage-rows.js';

/** 够用的迷你 DOM：只实现行列表用到的几个方法 */
class FakeRow {
  parent: FakeParent | null = null;
  constructor(readonly label: string) {}
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
}

class FakeParent {
  children: FakeRow[] = [];
  insertBefore(row: FakeRow, ref: FakeRow | null) {
    row.remove();
    const index = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(index, 0, row);
    row.parent = this;
  }
  append(row: FakeRow) { this.insertBefore(row, null); }
  replaceChildren() {
    for (const row of [...this.children]) row.remove();
  }
}

const ev = (timestamp: number, tokens = 1) => ({ timestamp, model: 'm', kind: '', tokens, requests: 1 });
const labels = (parent: FakeParent) => parent.children.map(row => row.label);

function setup() {
  const parent = new FakeParent();
  const created: string[] = [];
  const list = createRowList(parent as never, ((event: { timestamp: number }) => {
    created.push(String(event.timestamp));
    return new FakeRow(String(event.timestamp));
  }) as never);
  return { parent, list, created };
}

describe('明细行增量更新', () => {
  test('新数据只创建新增的行，已有的行是同一个元素', () => {
    const { parent, list, created } = setup();
    list.replace([ev(3), ev(2), ev(1)]);
    const [row3, row2, row1] = parent.children;
    expect(created).toEqual(['3', '2', '1']);

    list.replace([ev(5), ev(4), ev(3), ev(2), ev(1)]);
    expect(created).toEqual(['3', '2', '1', '5', '4']);
    expect(labels(parent)).toEqual(['5', '4', '3', '2', '1']);
    expect(parent.children.slice(2)).toEqual([row3, row2, row1]);
  });

  test('已经不在新数据里的行被删掉，其余保持顺序', () => {
    const { parent, list, created } = setup();
    list.replace([ev(4), ev(3), ev(2), ev(1)]);
    list.replace([ev(5), ev(3), ev(1)]);
    expect(labels(parent)).toEqual(['5', '3', '1']);
    expect(created).toEqual(['4', '3', '2', '1', '5']);
  });

  test('顺序变了就挪动已有的行，不重新创建', () => {
    const { parent, list, created } = setup();
    list.replace([ev(1), ev(2), ev(3)]);
    list.replace([ev(3), ev(2), ev(1)]);
    expect(labels(parent)).toEqual(['3', '2', '1']);
    expect(created).toEqual(['1', '2', '3']);
  });

  test('同一条记录内容变了（比如 Token 数更新），换成新行', () => {
    const { parent, list } = setup();
    list.replace([ev(2, 10), ev(1, 10)]);
    const old = parent.children[1];
    list.replace([ev(2, 99), ev(1, 10)]);
    expect(parent.children[1]).toBe(old);
    expect(parent.children[0]).not.toBe(old);
    expect(labels(parent)).toEqual(['2', '1']);
  });

  test('翻页追加到末尾，翻页期间出现的重复记录会被忽略', () => {
    const { parent, list } = setup();
    list.replace([ev(5), ev(4)]);
    list.append([ev(4), ev(3), ev(3), ev(2)]);
    expect(labels(parent)).toEqual(['5', '4', '3', '2']);
    expect(list.size).toBe(4);
    expect(list.events.map(event => event.timestamp)).toEqual([5, 4, 3, 2]);
  });

  test('页内重复的记录只显示一次；清空后可以重新开始', () => {
    const { parent, list } = setup();
    list.replace([ev(2), ev(2), ev(1)]);
    expect(labels(parent)).toEqual(['2', '1']);
    list.clear();
    expect(parent.children).toEqual([]);
    expect(list.size).toBe(0);
    list.replace([ev(9)]);
    expect(labels(parent)).toEqual(['9']);
  });
});
