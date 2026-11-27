import {
  MAX_PATHS,
  PATHS_HEADER,
  baseName,
  fromFileUri,
  joinPaths,
  makeRef,
  parentDir,
  parsePathText,
  shortDir,
  splitPaths,
  tildePath,
} from '../static/js/core/path-refs.js';

const file = (p: string) => makeRef(p, 'file');
const folder = (p: string) => makeRef(p, 'folder');

describe('路径的显示信息', () => {
  test('文件名和所在目录；用户目录缩写成 ~', () => {
    expect(makeRef('/Users/k/Downloads/报告 1.pdf', 'file')).toEqual({
      path: '/Users/k/Downloads/报告 1.pdf',
      kind: 'file',
      name: '报告 1.pdf',
      dir: '~/Downloads',
    });
  });

  test('文件夹：结尾斜杠被去掉，名字取最后一段', () => {
    expect(makeRef('/Users/k/proj/docs/', 'folder')).toMatchObject({ path: '/Users/k/proj/docs', name: 'docs', dir: '~/proj' });
  });

  test('根目录下的文件：目录是 /', () => {
    expect(makeRef('/etc', 'folder')).toMatchObject({ name: 'etc', dir: '/' });
    expect(parentDir('/a')).toBe('/');
    expect(baseName('/')).toBe('/');
  });

  test('Linux / Windows 的用户目录也缩写', () => {
    expect(tildePath('/home/bob/code/x')).toBe('~/code/x');
    expect(tildePath('C:\\Users\\Bob\\code\\x')).toBe('~\\code\\x');
    expect(tildePath('/opt/data')).toBe('/opt/data');
  });

  test('Windows 路径：用反斜杠切分', () => {
    expect(baseName('C:\\Users\\Bob\\a.txt')).toBe('a.txt');
    expect(parentDir('C:\\Users\\Bob\\a.txt')).toBe('C:\\Users\\Bob');
  });

  test('目录太长：留开头和结尾，中间用 … 代替；不长就原样', () => {
    expect(shortDir('~/Downloads')).toBe('~/Downloads');
    const short = shortDir('~/work/company/project/packages/server/src/utils/helpers', 30);
    expect(short.length).toBeLessThanOrEqual(34);
    expect(short.startsWith('~/work')).toBe(true);
    expect(short).toContain('…');
    expect(short.endsWith('helpers')).toBe(true);
  });
});

describe('joinPaths / splitPaths：消息文字里的路径段', () => {
  test('文字 + 路径：拼出约定格式，文件夹以 / 结尾', () => {
    const text = joinPaths('看一下这两个', [file('/Users/k/a.ts'), folder('/Users/k/docs')]);
    expect(text).toBe(`看一下这两个\n\n${PATHS_HEADER}\n- /Users/k/a.ts\n- /Users/k/docs/`);
  });

  test('只有路径没有文字：不留多余空行', () => {
    expect(joinPaths('  ', [file('/a/b')])).toBe(`${PATHS_HEADER}\n- /a/b`);
  });

  test('没有路径：原样返回（去首尾空白）', () => {
    expect(joinPaths(' 你好 ', [])).toBe('你好');
    expect(joinPaths('你好', undefined)).toBe('你好');
  });

  test('拼了再拆：正文和路径都能还原（含空格、中文、文件夹）', () => {
    const refs = [file('/Users/k/我的 文件/报告 1.pdf'), folder('/Users/k/proj/src')];
    const out = splitPaths(joinPaths('帮我看看', refs));
    expect(out.body).toBe('帮我看看');
    expect(out.refs.map((r) => [r.kind, r.path])).toEqual([
      ['file', '/Users/k/我的 文件/报告 1.pdf'],
      ['folder', '/Users/k/proj/src'],
    ]);
  });

  test('只有路径段：正文为空', () => {
    expect(splitPaths(joinPaths('', [file('/a/b.txt')]))).toMatchObject({ body: '', refs: [{ name: 'b.txt' }] });
  });

  test('普通文字、没有路径段：整段当正文', () => {
    expect(splitPaths('就是一句话')).toEqual({ body: '就是一句话', refs: [] });
    expect(splitPaths('')).toEqual({ body: '', refs: [] });
    expect(splitPaths(undefined)).toEqual({ body: '', refs: [] });
  });

  test('标题行后面不是规整的路径列表：不当路径段，原文保留', () => {
    const text = `说明\n\n${PATHS_HEADER}\n- /a/b\n随便写的一句话`;
    expect(splitPaths(text)).toEqual({ body: text, refs: [] });
    const rel = `${PATHS_HEADER}\n- src/a.ts`;
    expect(splitPaths(rel)).toEqual({ body: rel, refs: [] });
  });

  test('标题行不在行首（夹在一句话中间）：不当路径段', () => {
    const text = `请看${PATHS_HEADER}\n- /a/b`;
    expect(splitPaths(text).refs).toEqual([]);
  });
});

describe('parsePathText：粘贴 / 拖入的文字是不是路径', () => {
  test('一个绝对路径', () => {
    expect(parsePathText('/Users/k/proj/a.ts')).toEqual(['/Users/k/proj/a.ts']);
  });

  test('~/ 开头、带引号、前后有空白', () => {
    expect(parsePathText('  "~/Downloads/a b.pdf"  ')).toEqual(['~/Downloads/a b.pdf']);
  });

  test('多行：每行一个路径，空行忽略', () => {
    expect(parsePathText('/a/b\n\n/c/d\r\n')).toEqual(['/a/b', '/c/d']);
  });

  test('file:// 链接（拖入时的 text/uri-list）：解码，# 注释行忽略', () => {
    expect(parsePathText('# comment\nfile:///Users/k/%E6%96%87%E4%BB%B6/a%20b.txt')).toEqual(['/Users/k/文件/a b.txt']);
  });

  test('只要有一行不是路径，整段都不当路径', () => {
    expect(parsePathText('/a/b\n随便一句话')).toBeNull();
    expect(parsePathText('请看 /a/b')).toBeNull();
    expect(parsePathText('src/a.ts')).toBeNull();
    expect(parsePathText('')).toBeNull();
    expect(parsePathText(null)).toBeNull();
  });

  test('超过上限：不转', () => {
    const many = Array.from({ length: MAX_PATHS + 1 }, (_, i) => `/a/${i}`).join('\n');
    expect(parsePathText(many)).toBeNull();
    expect(parsePathText(many.split('\n').slice(0, MAX_PATHS).join('\n'))).toHaveLength(MAX_PATHS);
  });

  test('Windows 盘符路径也认', () => {
    expect(parsePathText('C:\\Users\\Bob\\a.txt')).toEqual(['C:\\Users\\Bob\\a.txt']);
  });
});

describe('fromFileUri', () => {
  test('file 链接 -> 路径；其它协议 / 乱写 -> null', () => {
    expect(fromFileUri('file:///a/b%20c')).toBe('/a/b c');
    expect(fromFileUri('file:///C:/Users/a.txt')).toBe('C:/Users/a.txt');
    expect(fromFileUri('https://x.com/a')).toBeNull();
    expect(fromFileUri('not a url')).toBeNull();
  });
});
