import { mergeStaged, takeable } from '../static/js/core/staged-merge.js';
import { MAX_IMAGES } from '../static/js/core/limits.js';
import { joinPaths, makeRef } from '../static/js/core/path-refs.js';

const img = (n: number) => ({ file: `f${n}.png`, name: `f${n}.png`, type: 'image/png', size: 1, url: `/u/${n}` });
const card = (id: string, text: string, images: ReturnType<typeof img>[] = []) => ({ id, text, images });

describe('排队区卡片合并成一条回复', () => {
  test('没有卡片：什么都不取', () => {
    expect(mergeStaged([])).toEqual({ text: '', images: [], taken: [] });
  });

  test('只有一张卡片：原样发出，不加编号', () => {
    const r = mergeStaged([card('a', '把按钮改成圆角', [img(1)])]);
    expect(r.text).toBe('把按钮改成圆角');
    expect(r.images).toHaveLength(1);
    expect(r.taken.map((c) => c.id)).toEqual(['a']);
  });

  test('多张卡片：按顺序编号，图片依次合并', () => {
    const r = mergeStaged([card('a', '先改颜色', [img(1)]), card('b', '再改字号', [img(2), img(3)])]);
    expect(r.text).toBe('1. 先改颜色\n\n2. 再改字号');
    expect(r.images.map((i) => i.file)).toEqual(['f1.png', 'f2.png', 'f3.png']);
    expect(r.taken.map((c) => c.id)).toEqual(['a', 'b']);
  });

  test('只有图片的卡片：编号后面写“（见图片）”，不留空的编号', () => {
    const r = mergeStaged([card('a', '看这个'), card('b', '', [img(1)])]);
    expect(r.text).toBe('1. 看这个\n\n2. （见图片）');
  });

  test('各张卡片的“附带路径”段合并、去重，放在最后', () => {
    const a = joinPaths('改这个文件', [makeRef('/p/a.ts', 'file'), makeRef('/p/dir', 'folder')]);
    const b = joinPaths('再看这个', [makeRef('/p/a.ts', 'file'), makeRef('/p/b.ts', 'file')]);
    const r = mergeStaged([card('a', a), card('b', b)]);
    expect(r.text).toBe(joinPaths('1. 改这个文件\n\n2. 再看这个', [makeRef('/p/a.ts', 'file'), makeRef('/p/dir', 'folder'), makeRef('/p/b.ts', 'file')]));
  });

  test('图片总数超过上限：放不下的卡片留在排队区，顺序不乱、不跳着取', () => {
    const six = Array.from({ length: MAX_IMAGES - 1 }, (_, i) => img(i));
    const r = mergeStaged([card('a', '第一条', six), card('b', '第二条', [img(10), img(11)]), card('c', '第三条')]);
    expect(r.taken.map((c) => c.id)).toEqual(['a']); // b 放不下就停，c 不能越过 b 先发
    expect(r.text).toBe('第一条');
  });

  test('文字总长超过上限：放不下的卡片留在排队区', () => {
    const r = mergeStaged([card('a', 'x'.repeat(30)), card('b', 'y'.repeat(30))], { maxChars: 40 });
    expect(r.taken.map((c) => c.id)).toEqual(['a']);
  });

  test('第一张卡片无论如何都会带上', () => {
    const r = mergeStaged([card('a', 'x'.repeat(100))], { maxChars: 10 });
    expect(r.taken.map((c) => c.id)).toEqual(['a']);
  });
});

describe('自动发送绕开正忙的卡片', () => {
  const cards = [card('a', '一'), card('b', '二'), card('c', '三')];

  test('没有正忙的卡片：全部可以发', () => {
    expect(takeable(cards, () => false).map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  test('中间一张正在编辑：只发它前面的，它和后面的留着（不越过它去发后面的）', () => {
    expect(takeable(cards, (id) => id === 'b').map((c) => c.id)).toEqual(['a']);
  });

  test('第一张就正忙：什么都不发', () => {
    expect(takeable(cards, (id) => id === 'a')).toEqual([]);
    expect(mergeStaged(takeable(cards, (id) => id === 'a')).taken).toEqual([]);
  });
});
