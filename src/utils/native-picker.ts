/**
 * 弹出系统自带的「选择文件 / 文件夹」对话框，返回真实的本地路径。
 *
 * 网页本身拿不到本地文件的路径（浏览器的安全限制），而 MCP 服务就跑在这台电脑上，
 * 所以由服务端来弹框：用户选完，页面只拿到路径，文件不上传、不复制，AI 直接读原文件。
 *
 * macOS 用 osascript（已实测）；Windows（PowerShell）和 Linux（zenity）是按各自系统的标准做法写的，没在对应系统上跑过。
 */

import { execFile } from 'child_process';

export type PickKind = 'file' | 'folder';

/** 当前系统没有可用的选择框（比如 Linux 没装 zenity） */
export class PickerUnsupportedError extends Error {}

export interface PickerCommand {
  cmd: string;
  args: string[];
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** 命令根本没找到（ENOENT） */
  missing?: boolean;
}

export type Runner = (cmd: string, args: string[], timeoutMs: number) => Promise<RunResult>;

const TITLE = { file: '选择要发给 AI 的文件', folder: '选择要发给 AI 的文件夹' } as const;
/** 对话框开着不管的话，十分钟后自动收掉 */
const PICKER_TIMEOUT_MS = 10 * 60 * 1000;

function macScript(kind: PickKind): string[] {
  const choose = kind === 'file' ? 'choose file' : 'choose folder';
  return [
    'tell current application to activate', // 让对话框出现在最前面，别藏在浏览器后面
    `set picked to ${choose} with prompt "${TITLE[kind]}" with multiple selections allowed`,
    'set out to {}',
    'repeat with f in picked',
    'set end of out to POSIX path of f',
    'end repeat',
    "set AppleScript's text item delimiters to linefeed",
    'return out as text',
  ];
}

function windowsScript(kind: PickKind): string {
  const owner = '$o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true}';
  if (kind === 'file') {
    return [
      'Add-Type -AssemblyName System.Windows.Forms',
      owner,
      `$d = New-Object System.Windows.Forms.OpenFileDialog -Property @{Multiselect=$true; Title='${TITLE.file}'}`,
      "if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write(($d.FileNames -join \"`n\")) }",
    ].join('; ');
  }
  return [
    'Add-Type -AssemblyName System.Windows.Forms',
    owner,
    `$d = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{Description='${TITLE.folder}'}`,
    "if ($d.ShowDialog($o) -eq 'OK') { [Console]::Out.Write($d.SelectedPath) }",
  ].join('; ');
}

/** 各系统弹框用的命令；不支持的系统返回 null */
export function buildPickerCommand(platform: NodeJS.Platform, kind: PickKind): PickerCommand | null {
  switch (platform) {
    case 'darwin':
      return { cmd: 'osascript', args: macScript(kind).flatMap((line) => ['-e', line]) };
    case 'win32':
      return { cmd: 'powershell', args: ['-NoProfile', '-STA', '-Command', windowsScript(kind)] };
    case 'linux':
      return {
        cmd: 'zenity',
        args: ['--file-selection', '--multiple', '--separator=\n', `--title=${TITLE[kind]}`, ...(kind === 'folder' ? ['--directory'] : [])],
      };
    default:
      return null;
  }
}

/** 命令输出：一行一个路径，去空行、去重 */
export function parsePickerOutput(stdout: string): string[] {
  const seen = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    const p = line.trim();
    if (p) seen.add(p);
  }
  return [...seen];
}

/** 用户点了「取消」：macOS 是 -128 错误，其余系统是非 0 退出码且没有输出 */
function isCancel(r: RunResult): boolean {
  if (/-128|User canceled/i.test(r.stderr)) return true;
  return r.code !== 0 && !r.stdout.trim() && !r.stderr.trim();
}

const defaultRun: Runner = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: string | number }) | null;
      if (e && e.code === 'ENOENT') return resolve({ code: null, stdout: '', stderr: '', missing: true });
      resolve({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });

/**
 * 弹框让用户选，返回选中的路径；点了取消返回 []。
 * 这个系统没有可用的选择框时抛 PickerUnsupportedError；其它失败抛普通 Error。
 */
export async function pickPaths(
  kind: PickKind,
  deps: { platform?: NodeJS.Platform; run?: Runner } = {}
): Promise<string[]> {
  const platform = deps.platform ?? process.platform;
  const command = buildPickerCommand(platform, kind);
  if (!command) throw new PickerUnsupportedError(`当前系统（${platform}）不支持弹出选择框`);

  const result = await (deps.run ?? defaultRun)(command.cmd, command.args, PICKER_TIMEOUT_MS);
  if (result.missing) throw new PickerUnsupportedError(`没有找到 ${command.cmd}，无法弹出选择框`);
  if (isCancel(result)) return [];
  if (result.code !== 0) throw new Error(result.stderr.trim() || `选择框异常退出（${result.code}）`);
  return parsePickerOutput(result.stdout);
}
