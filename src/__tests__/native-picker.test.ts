import { jest } from '@jest/globals';
import { PickerUnsupportedError, buildPickerCommand, parsePickerOutput, pickPaths, type RunResult, type Runner } from '../utils/native-picker.js';

const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
const runner = (result: RunResult): Runner => async () => result;

describe('buildPickerCommand：各系统的弹框命令', () => {
  test('macOS：osascript，选文件用 choose file、选文件夹用 choose folder，都允许多选', () => {
    const file = buildPickerCommand('darwin', 'file')!;
    const folder = buildPickerCommand('darwin', 'folder')!;
    expect(file.cmd).toBe('osascript');
    expect(file.args.join('\n')).toContain('choose file');
    expect(folder.args.join('\n')).toContain('choose folder');
    for (const c of [file, folder]) {
      expect(c.args.join('\n')).toContain('with multiple selections allowed');
      expect(c.args.join('\n')).toContain('POSIX path of f');
      // 每一行脚本前面都是 -e
      expect(c.args.filter((_, i) => i % 2 === 0).every((a) => a === '-e')).toBe(true);
    }
  });

  test('Windows：powershell，文件多选、文件夹单选', () => {
    const file = buildPickerCommand('win32', 'file')!;
    const folder = buildPickerCommand('win32', 'folder')!;
    expect(file.cmd).toBe('powershell');
    expect(file.args.join(' ')).toContain('OpenFileDialog');
    expect(file.args.join(' ')).toContain('Multiselect=$true');
    expect(folder.args.join(' ')).toContain('FolderBrowserDialog');
  });

  test('Linux：zenity，选文件夹多一个 --directory', () => {
    expect(buildPickerCommand('linux', 'file')).toMatchObject({ cmd: 'zenity' });
    expect(buildPickerCommand('linux', 'file')!.args).not.toContain('--directory');
    expect(buildPickerCommand('linux', 'folder')!.args).toContain('--directory');
  });

  test('其它系统：没有命令', () => {
    expect(buildPickerCommand('freebsd', 'file')).toBeNull();
  });
});

describe('parsePickerOutput', () => {
  test('一行一个路径，去掉空行和首尾空白，去重', () => {
    expect(parsePickerOutput('/a/b.txt\n\n  /c/d  \n/a/b.txt\n')).toEqual(['/a/b.txt', '/c/d']);
  });

  test('Windows 的 \\r\\n 换行', () => {
    expect(parsePickerOutput('C:\\a.txt\r\nC:\\b.txt\r\n')).toEqual(['C:\\a.txt', 'C:\\b.txt']);
  });

  test('空输出：没有路径', () => {
    expect(parsePickerOutput('')).toEqual([]);
  });
});

describe('pickPaths', () => {
  test('选了东西：返回路径', async () => {
    expect(await pickPaths('file', { platform: 'darwin', run: runner(ok('/a/b.txt\n/c/d.md\n')) })).toEqual(['/a/b.txt', '/c/d.md']);
  });

  test('macOS 点取消（-128）：返回空数组，不报错', async () => {
    const r: RunResult = { code: 1, stdout: '', stderr: '56:80: execution error: User canceled. (-128)' };
    expect(await pickPaths('file', { platform: 'darwin', run: runner(r) })).toEqual([]);
  });

  test('Linux zenity 点取消（退出码 1、无输出）：返回空数组', async () => {
    expect(await pickPaths('file', { platform: 'linux', run: runner({ code: 1, stdout: '', stderr: '' }) })).toEqual([]);
  });

  test('命令不存在：抛「不支持」', async () => {
    const r: RunResult = { code: null, stdout: '', stderr: '', missing: true };
    await expect(pickPaths('file', { platform: 'linux', run: runner(r) })).rejects.toBeInstanceOf(PickerUnsupportedError);
  });

  test('系统不支持：抛「不支持」，根本不会去跑命令', async () => {
    const run = jest.fn();
    await expect(pickPaths('file', { platform: 'freebsd', run })).rejects.toBeInstanceOf(PickerUnsupportedError);
    expect(run).not.toHaveBeenCalled();
  });

  test('其它失败：抛带原因的普通错误', async () => {
    const r: RunResult = { code: 2, stdout: '', stderr: 'boom' };
    await expect(pickPaths('file', { platform: 'darwin', run: runner(r) })).rejects.toThrow('boom');
  });
});
