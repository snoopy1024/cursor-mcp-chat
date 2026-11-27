import fs from 'fs';
import os from 'os';
import path from 'path';
import { MAX_STAT_PATHS, normalizeInputPath, statPath, statPaths } from '../utils/path-info.js';

let dir: string;
let file: string;
let folder: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cf-pathinfo-')));
  file = path.join(dir, 'report 1.txt');
  folder = path.join(dir, 'src');
  fs.writeFileSync(file, 'hello');
  fs.mkdirSync(folder);
});

describe('normalizeInputPath：整理成绝对路径', () => {
  const home = '/Users/tester';

  test('绝对路径原样保留，结尾斜杠去掉', () => {
    expect(normalizeInputPath('/a/b/c', home)).toBe('/a/b/c');
    expect(normalizeInputPath('/a/b/c/', home)).toBe('/a/b/c');
    expect(normalizeInputPath('/', home)).toBe('/');
  });

  test('~ 展开成用户目录', () => {
    expect(normalizeInputPath('~/Downloads/x.pdf', home)).toBe('/Users/tester/Downloads/x.pdf');
    expect(normalizeInputPath('~', home)).toBe(home);
  });

  test('去掉首尾空白和成对的引号', () => {
    expect(normalizeInputPath('  "/a/b c/d.txt"  ', home)).toBe('/a/b c/d.txt');
    expect(normalizeInputPath("'/a/b'", home)).toBe('/a/b');
  });

  test('file:// 链接：解码中文和空格', () => {
    expect(normalizeInputPath('file:///Users/tester/%E6%96%87%E4%BB%B6/a%20b.txt', home)).toBe('/Users/tester/文件/a b.txt');
  });

  test('相对路径、普通句子、空串、超长、带 NUL：不是路径', () => {
    expect(normalizeInputPath('src/a.ts', home)).toBeNull();
    expect(normalizeInputPath('./a.ts', home)).toBeNull();
    expect(normalizeInputPath('hello world', home)).toBeNull();
    expect(normalizeInputPath('', home)).toBeNull();
    expect(normalizeInputPath(`/${'a'.repeat(2000)}`, home)).toBeNull();
    expect(normalizeInputPath('/a\0b', home)).toBeNull();
  });
});

describe('statPath：核对路径', () => {
  test('文件：返回类型和大小（路径里带空格也行）', () => {
    const info = statPath(file);
    expect(info).toMatchObject({ exists: true, kind: 'file', size: 5, path: file });
  });

  test('文件夹：返回类型，没有 size；结尾带斜杠也认', () => {
    const info = statPath(`${folder}/`);
    expect(info).toMatchObject({ exists: true, kind: 'folder', path: folder });
    expect(info.size).toBeUndefined();
  });

  test('不存在的路径：exists=false，但仍给出规范化后的路径', () => {
    expect(statPath(path.join(dir, 'nope.txt'))).toMatchObject({ exists: false, path: path.join(dir, 'nope.txt') });
  });

  test('相对路径：exists=false，path 为空', () => {
    expect(statPath('src/a.ts')).toMatchObject({ exists: false, path: '' });
  });

  test('~ 开头的路径按传入的 home 展开', () => {
    expect(statPath('~/report 1.txt', dir)).toMatchObject({ exists: true, kind: 'file', path: file });
  });

  test('终端风格的反斜杠转义空格也能认出来', () => {
    if (process.platform === 'win32') return;
    const escaped = file.replace(/ /g, '\\ ');
    expect(statPath(escaped)).toMatchObject({ exists: true, kind: 'file', path: file });
  });

  test('原样传回 input', () => {
    expect(statPath(`"${file}"`).input).toBe(`"${file}"`);
  });
});

describe('statPaths：批量', () => {
  test('逐条核对；非字符串的项直接丢掉', () => {
    const items = statPaths([file, folder, 42, path.join(dir, 'x')]);
    expect(items.map((i) => i.exists)).toEqual([true, true, false]);
  });

  test(`最多核对 ${MAX_STAT_PATHS} 条`, () => {
    expect(statPaths(Array.from({ length: MAX_STAT_PATHS + 10 }, () => file))).toHaveLength(MAX_STAT_PATHS);
  });
});
