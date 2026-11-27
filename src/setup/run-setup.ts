/**
 * `cursor-mcp-chat setup`：把本应用接进 Cursor（读写磁盘的部分）。
 *
 * - 写 <cursorDir>/mcp.json 和 hooks.json（默认 ~/.cursor，Mac / Windows 都是这个位置）
 * - 改之前先备份成 .bak-<时间>，内容没变化就不写也不备份
 * - 文件不是合法 JSON 时一个字都不动，直接报错
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEFAULT_WEB_PORT } from '../types/index.js';
import {
  SERVER_KEY,
  SetupTarget,
  cliPath,
  hookPath,
  mergeHooksConfig,
  mergeMcpConfig,
  removeFromHooksConfig,
  removeFromMcpConfig
} from './cursor-config.js';
import { RULE_FILE_NAME, buildRule } from './rule-template.js';

export interface SetupOptions {
  /** Cursor 配置目录，默认 ~/.cursor */
  cursorDir?: string;
  port?: number;
  /** 撤销之前写入的配置 */
  remove?: boolean;
  /** 在这个目录下生成 .cursor/rules/<名字>.mdc */
  ruleDir?: string;
  dryRun?: boolean;
  nodePath?: string;
  packageRoot?: string;
}

export interface FileChange {
  file: string;
  status: 'created' | 'updated' | 'unchanged' | 'removed' | 'skipped';
  backup?: string;
  note?: string;
}

export class SetupError extends Error {}

/** dist/setup/run-setup.js 往上两层就是包根目录 */
export function defaultPackageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/**
 * 写进配置的 node 路径要「升级后还在」：
 * process.execPath 是解析过符号链接的真实路径（Homebrew 下带版本号 .../Cellar/node/25.2.1/bin/node，brew upgrade 后就没了），
 * 所以优先找 PATH 里指向同一个 node 的那条路径（如 /opt/homebrew/bin/node），找不到才用真实路径。
 */
export function stableNodePath(
  execPath: string = process.execPath,
  pathEnv: string | undefined = process.env['PATH'],
  platform: NodeJS.Platform = process.platform
): string {
  const exe = platform === 'win32' ? 'node.exe' : 'node';
  let real: string;
  try {
    real = fs.realpathSync(execPath);
  } catch {
    return execPath;
  }
  for (const dir of (pathEnv ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    const candidate = path.join(dir, exe);
    try {
      if (fs.realpathSync(candidate) === real) return candidate;
    } catch {
      /* 这个目录里没有 node，继续找 */
    }
  }
  return execPath;
}

/** npx 的临时缓存里的包会被清掉，写进配置的路径很快失效，必须先全局安装 */
export function isNpxCache(packageRoot: string): boolean {
  return packageRoot.split(/[\\/]/).includes('_npx');
}

function readJson(file: string): Record<string, any> | undefined {
  if (!fs.existsSync(file)) return undefined;
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顶层不是对象');
    return parsed;
  } catch (error) {
    throw new SetupError(`${file} 不是合法的 JSON（${(error as Error).message}），为了不弄坏它，我没有改动。请先修好再重试。`);
  }
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function writeJson(file: string, before: Record<string, any> | undefined, after: Record<string, any>, dryRun: boolean): FileChange {
  if (before && JSON.stringify(before) === JSON.stringify(after)) return { file, status: 'unchanged' };
  if (dryRun) return { file, status: before ? 'updated' : 'created', note: '（试运行，没有写入）' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  if (before) {
    backup = `${file}.bak-${timestamp()}`;
    fs.copyFileSync(file, backup);
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(after, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return { file, status: before ? 'updated' : 'created', ...(backup ? { backup } : {}) };
}

export function runSetup(options: SetupOptions = {}): FileChange[] {
  const cursorDir = options.cursorDir ?? path.join(os.homedir(), '.cursor');
  const target: SetupTarget = {
    nodePath: options.nodePath ?? stableNodePath(),
    packageRoot: options.packageRoot ?? defaultPackageRoot(),
    ...(options.port && options.port !== DEFAULT_WEB_PORT ? { port: options.port } : {})
  };
  const dryRun = !!options.dryRun;

  if (!options.remove) {
    if (isNpxCache(target.packageRoot)) {
      throw new SetupError('当前是通过 npx 临时运行的，包会被缓存清理，写进配置的路径很快失效。请先全局安装再运行：\n  npm install -g cursor-mcp-chat\n  cursor-mcp-chat setup');
    }
    for (const file of [cliPath(target), hookPath(target, 'claim-hook.js'), hookPath(target, 'queued-hook.js'), hookPath(target, 'stop-hook.js')]) {
      if (!fs.existsSync(file)) throw new SetupError(`找不到 ${file}，包没有 build 或安装不完整。`);
    }
  }

  const mcpFile = path.join(cursorDir, 'mcp.json');
  const hooksFile = path.join(cursorDir, 'hooks.json');
  // 两个文件都先读完、校验完，再动手写：任何一个有问题都不会留下写一半的状态
  const mcpBefore = readJson(mcpFile);
  const hooksBefore = readJson(hooksFile);
  const changes: FileChange[] = [];

  if (options.remove) {
    changes.push(mcpBefore ? writeJson(mcpFile, mcpBefore, removeFromMcpConfig(mcpBefore), dryRun) : { file: mcpFile, status: 'skipped', note: '文件不存在' });
    changes.push(hooksBefore ? writeJson(hooksFile, hooksBefore, removeFromHooksConfig(hooksBefore), dryRun) : { file: hooksFile, status: 'skipped', note: '文件不存在' });
    return changes;
  }

  changes.push(writeJson(mcpFile, mcpBefore, mergeMcpConfig(mcpBefore, target), dryRun));
  changes.push(writeJson(hooksFile, hooksBefore, mergeHooksConfig(hooksBefore, target), dryRun));

  if (options.ruleDir) {
    const ruleFile = path.join(options.ruleDir, '.cursor', 'rules', RULE_FILE_NAME);
    if (fs.existsSync(ruleFile)) {
      changes.push({ file: ruleFile, status: 'skipped', note: '已存在，没有覆盖' });
    } else if (dryRun) {
      changes.push({ file: ruleFile, status: 'created', note: '（试运行，没有写入）' });
    } else {
      fs.mkdirSync(path.dirname(ruleFile), { recursive: true });
      fs.writeFileSync(ruleFile, buildRule(SERVER_KEY));
      changes.push({ file: ruleFile, status: 'created' });
    }
  }
  return changes;
}
