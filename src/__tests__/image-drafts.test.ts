/**
 * 输入框里没发出去的图片（core/image-drafts.js）：按对话各存一份，
 * 在 A 对话粘贴图片、切到 B、再切回 A，A 的图片必须还在。
 */
import { createImageDrafts } from '../static/js/core/image-drafts.js';
import { MAX_IMAGES } from '../static/js/core/limits.js';

const img = (name: string) => ({ name, data: `data:image/png;base64,${name}`, type: 'image/png', size: 10 });
const names = (list: { name: string }[]) => list.map((i) => i.name);

/** id 用递增数字，断言时好认 */
function make(max?: number) {
  let n = 0;
  const newId = () => `id${++n}`;
  return createImageDrafts(max === undefined ? { newId } : { max, newId });
}

describe('输入框图片草稿：按对话各存一份', () => {
  test('每个对话有自己的图片，互不影响', () => {
    const d = make();
    d.add('A', [img('a1'), img('a2')]);
    d.add('B', [img('b1')]);

    expect(names(d.list('A'))).toEqual(['a1', 'a2']);
    expect(names(d.list('B'))).toEqual(['b1']);
    expect(d.count('A')).toBe(2);
    expect(d.count('C')).toBe(0);
    expect(d.list('C')).toEqual([]);
  });

  test('A 放了图片，去 B 里加、删、清空，再回到 A：A 的图片原样还在（本次 bug）', () => {
    const d = make();
    d.add('A', [img('a1')]);

    d.add('B', [img('b1'), img('b2')]);
    d.remove('B', d.list('B')[0]!.id);
    d.clear('B');

    expect(names(d.list('A'))).toEqual(['a1']);
    expect(d.count('B')).toBe(0);
  });

  test('每张图都有自己的 id，数据原样保存', () => {
    const d = make();
    d.add('A', [img('a1'), img('a2')]);
    const [first, second] = d.list('A');
    expect(first).toEqual({ id: 'id1', ...img('a1') });
    expect(second).toEqual({ id: 'id2', ...img('a2') });
  });

  test('add 只取需要的字段：多带的东西不会存进去', () => {
    const d = make();
    d.add('A', [{ ...img('a1'), url: '/should-not-be-kept', extra: 1 } as ReturnType<typeof img>]);
    expect(Object.keys(d.list('A')[0]!).sort()).toEqual(['data', 'id', 'name', 'size', 'type']);
  });

  test('list 返回副本：外面改数组不会动到存着的图片', () => {
    const d = make();
    d.add('A', [img('a1')]);
    d.list('A').length = 0;
    d.list('A').push({ id: 'x', ...img('x') });
    expect(names(d.list('A'))).toEqual(['a1']);
  });
});

describe('输入框图片草稿：数量上限', () => {
  test('默认上限就是一条消息最多能带的图片数', () => {
    const d = make();
    const many = Array.from({ length: MAX_IMAGES + 2 }, (_, i) => img(`i${i}`));
    expect(d.add('A', many)).toEqual({ added: MAX_IMAGES, dropped: 2 });
    expect(d.count('A')).toBe(MAX_IMAGES);
  });

  test('放不下的丢掉并告诉调用方丢了几张；已经放进去的不受影响', () => {
    const d = make(3);
    expect(d.add('A', [img('1'), img('2')])).toEqual({ added: 2, dropped: 0 });
    expect(d.add('A', [img('3'), img('4'), img('5')])).toEqual({ added: 1, dropped: 2 });
    expect(names(d.list('A'))).toEqual(['1', '2', '3']);
    expect(d.add('A', [img('6')])).toEqual({ added: 0, dropped: 1 });
  });

  test('上限是每个对话各自的：A 满了不影响 B', () => {
    const d = make(1);
    d.add('A', [img('a1')]);
    expect(d.add('B', [img('b1')])).toEqual({ added: 1, dropped: 0 });
  });

  test('删掉一张之后又能再放一张', () => {
    const d = make(2);
    d.add('A', [img('1'), img('2')]);
    d.remove('A', d.list('A')[0]!.id);
    expect(d.add('A', [img('3')])).toEqual({ added: 1, dropped: 0 });
    expect(names(d.list('A'))).toEqual(['2', '3']);
  });
});

describe('输入框图片草稿：删除和清理', () => {
  test('remove 只删指定的那一张；删到没有了这个对话就不再占位', () => {
    const d = make();
    d.add('A', [img('a1'), img('a2')]);
    d.remove('A', d.list('A')[0]!.id);
    expect(names(d.list('A'))).toEqual(['a2']);
    d.remove('A', d.list('A')[0]!.id);
    expect(d.count('A')).toBe(0);
  });

  test('remove 一个不存在的 id / 对话：什么都不会发生', () => {
    const d = make();
    d.add('A', [img('a1')]);
    d.remove('A', 'nope');
    d.remove('Z', 'nope');
    expect(names(d.list('A'))).toEqual(['a1']);
  });

  test('clear 只清这个对话的，别的对话的不动；清一个没有图片的对话也没事', () => {
    const d = make();
    d.add('A', [img('a1')]);
    d.add('B', [img('b1')]);
    d.clear('A');
    d.clear('nobody');
    expect(d.count('A')).toBe(0);
    expect(names(d.list('B'))).toEqual(['b1']);
  });

  test('prune：只留下还存在的对话，被删的对话的图片一起清掉', () => {
    const d = make();
    d.add('A', [img('a1')]);
    d.add('B', [img('b1')]);
    d.add('C', [img('c1')]);

    d.prune(['A', 'C', 'D']);

    expect(names(d.list('A'))).toEqual(['a1']);
    expect(d.count('B')).toBe(0);
    expect(names(d.list('C'))).toEqual(['c1']);
  });

  test('prune 接受 Set 或数组', () => {
    const d = make();
    d.add('A', [img('a1')]);
    d.add('B', [img('b1')]);
    d.prune(new Set(['B']));
    expect(d.count('A')).toBe(0);
    expect(d.count('B')).toBe(1);
  });
});

describe('输入框图片草稿：没有对话时', () => {
  test('threadId 为空：图片没有归属，什么都不存，全部算丢掉', () => {
    const d = make();
    expect(d.add(null, [img('x'), img('y')])).toEqual({ added: 0, dropped: 2 });
    expect(d.add(undefined, [img('x')])).toEqual({ added: 0, dropped: 1 });
    expect(d.add('', [img('x')])).toEqual({ added: 0, dropped: 1 });
    expect(d.count(null)).toBe(0);
    expect(d.list(undefined)).toEqual([]);
  });
});
