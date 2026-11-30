/**
 * Cursor 配置的纯合并逻辑（不碰磁盘）：往 mcp.json / hooks.json 里加上、或撤掉本应用的条目。
 *
 * 原则：只动属于我们的条目，别人的 MCP 和钩子原样保留；重复运行不会产生重复条目。
 */

import path from 'path';
import { APP_NAME } from '../types/index.js';

/** mcp.json 里 MCP 服务的名字（同时也是 AI 看到的工具前缀） */
export const SERVER_KEY = APP_NAME;

export interface SetupTarget {
  /** node 可执行文件的绝对路径：Cursor 从 Dock / 开始菜单启动时 PATH 往往不全，所以不写裸的 "node" */
  nodePath: string;
  /** 包根目录（里面有 dist/） */
  packageRoot: string;
  /** 聊天页端口；不传就用程序默认值，配置里不写 */
  port?: number;
  /** 可选钩子：AI 调 collect_feedback 前响一声（hooks/feedback-sound，仅 macOS） */
  sound?: boolean;
  /** 可选钩子：Cursor 开着 MAX / 高成本模式时拦截提问和 MCP 调用（hooks/max-guard，需要 Python 3） */
  maxGuard?: boolean;
  /** python3 可执行文件的绝对路径；maxGuard 为 true 时必填 */
  pythonPath?: string;
}

type Json = Record<string, any>;

interface HookEntry {
  command: string;
  matcher?: string;
  timeout?: number;
  loop_limit?: number;
  [key: string]: unknown;
}

/** 命令行参数里有空白或 shell 特殊字符就用双引号包起来（sh 和 cmd 都认） */
export function quoteArg(arg: string): string {
  return /[\s"&|<>^()%!;']/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

/** 启动 MCP 进程时给 node 的内存参数（见 mergeMcpConfig） */
export const NODE_MEMORY_FLAG = '--max-semi-space-size=1';

export const cliPath = (t: SetupTarget): string => path.join(t.packageRoot, 'dist', 'cli.js');
export const hookPath = (t: SetupTarget, file: string): string => path.join(t.packageRoot, 'dist', 'hooks', file);

/** 可选钩子的脚本在包根目录的 hooks/ 下（不参与编译），每个钩子一个文件夹 */
export const soundDir = (t: Pick<SetupTarget, 'packageRoot'>): string => path.join(t.packageRoot, 'hooks', 'feedback-sound');
export const soundScriptPath = (t: Pick<SetupTarget, 'packageRoot'>): string => path.join(soundDir(t), 'feedback-sound.sh');
export const soundAssetPath = (t: Pick<SetupTarget, 'packageRoot'>): string => path.join(soundDir(t), 'feedback-ding.mp3');
export const maxGuardPath = (t: Pick<SetupTarget, 'packageRoot'>): string => path.join(t.packageRoot, 'hooks', 'max-guard', 'max_guard.py');

/**
 * 认出「我们的」钩子：命令里指向 .../hooks/ 下我们自己的脚本，不管装在哪、node / python 路径是什么。
 * 核心钩子（claim / queued / stop）每次 setup 都会重写；可选钩子（响铃 / MAX 拦截）只在带了对应选项时重写，
 * 所以单纯再跑一次 setup（比如换了 Node 版本）不会把它们删掉；--remove 则全部撤掉。
 */
const isHookCommand = (re: RegExp) => (e: unknown): boolean => !!e && typeof e === 'object' && re.test(String((e as HookEntry).command ?? ''));
const isCoreHook = isHookCommand(/[\\/]hooks[\\/](claim|queued|stop)-hook\.js/);
const isSoundHook = isHookCommand(/[\\/]hooks[\\/]feedback-sound[\\/]feedback-sound\.sh/);
const isGuardHook = isHookCommand(/[\\/]hooks[\\/]max-guard[\\/]max_guard\.py/);
const isOurHook = (e: unknown): boolean => isCoreHook(e) || isSoundHook(e) || isGuardHook(e);

export function buildHookEntries(t: SetupTarget): Array<{ event: string; entry: HookEntry }> {
  const base = (file: string) => `${quoteArg(t.nodePath)} ${quoteArg(hookPath(t, file))}`;
  if (t.maxGuard && !t.pythonPath) throw new Error('maxGuard 需要 pythonPath（python3 的绝对路径）');
  const guard = (event: string) => `${quoteArg(t.pythonPath ?? '')} -I ${quoteArg(maxGuardPath(t))} ${event}`;
  return [
    // beforeMCPExecution 的顺序：响铃 → MAX 拦截 → 认领对话
    ...(t.sound ? [{ event: 'beforeMCPExecution', entry: { command: `/bin/bash ${quoteArg(soundScriptPath(t))}`, matcher: 'collect_feedback' } }] : []),
    ...(t.maxGuard ? [
      { event: 'beforeMCPExecution', entry: { command: guard('beforeMCPExecution'), timeout: 10 } },
      { event: 'beforeSubmitPrompt', entry: { command: guard('beforeSubmitPrompt'), timeout: 10 } }
    ] : []),
    { event: 'beforeMCPExecution', entry: { command: base('claim-hook.js'), matcher: 'collect_feedback', timeout: 10 } },
    { event: 'postToolUse', entry: { command: base('queued-hook.js'), timeout: 10 } },
    // --tool-prefix：stop 钩子叫 AI 回来时，提示语里的工具名要和 mcp.json 里的名字一致
    { event: 'stop', entry: { command: `${base('stop-hook.js')} --tool-prefix ${SERVER_KEY}`, timeout: 10, loop_limit: 6 } }
  ];
}

export function mergeMcpConfig(existing: Json | undefined, t: SetupTarget): Json {
  const out: Json = { ...(existing ?? {}) };
  const servers: Json = { ...(out['mcpServers'] ?? {}) };
  const prev: Json = servers[SERVER_KEY] ?? {};
  servers[SERVER_KEY] = {
    ...prev,
    command: t.nodePath,
    // --max-semi-space-size=1：把 V8 年轻代上限压到 1MB。实测每个进程少占 7~12MB 内存（空闲 73→66MB，用起来 95→83MB），
    // 代价是小对象回收更勤一点，CPU 没有可测出的变化。这个参数只能在启动 node 时传，进程里设置无效，所以放在 args 里
    args: [NODE_MEMORY_FLAG, cliPath(t)],
    // 单次 wait_feedback 会挂很久，Cursor 的工具超时必须放大，否则会被中途掐断
    timeout: 3600000,
    env: {
      ...(prev['env'] ?? {}),
      MCP_TRANSPORT_MODE: 'stdio',
      ...(t.port ? { MCP_WEB_PORT: String(t.port) } : {})
    }
  };
  out['mcpServers'] = servers;
  return out;
}

export function removeFromMcpConfig(existing: Json | undefined): Json {
  const out: Json = { ...(existing ?? {}) };
  if (out['mcpServers']) {
    const servers: Json = { ...out['mcpServers'] };
    delete servers[SERVER_KEY];
    out['mcpServers'] = servers;
  }
  return out;
}

export function mergeHooksConfig(existing: Json | undefined, t: SetupTarget): Json {
  const out: Json = { version: 1, ...(existing ?? {}) };
  const hooks: Json = { ...(out['hooks'] ?? {}) };
  // 先把要重写的旧钩子（不管指向哪个路径）摘掉，再按顺序加回去：重复运行 / 换了安装位置都不会留下重复或失效的条目
  const replaced = (e: unknown): boolean => isCoreHook(e) || (!!t.sound && isSoundHook(e)) || (!!t.maxGuard && isGuardHook(e));
  for (const event of Object.keys(hooks)) {
    if (Array.isArray(hooks[event])) hooks[event] = (hooks[event] as unknown[]).filter((e) => !replaced(e));
  }
  for (const { event, entry } of buildHookEntries(t)) {
    hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), entry];
  }
  out['hooks'] = hooks;
  return out;
}

export function removeFromHooksConfig(existing: Json | undefined): Json {
  const out: Json = { ...(existing ?? {}) };
  const hooks: Json = { ...(out['hooks'] ?? {}) };
  for (const event of Object.keys(hooks)) {
    if (!Array.isArray(hooks[event])) continue;
    const kept = (hooks[event] as unknown[]).filter((e) => !isOurHook(e));
    if (kept.length) hooks[event] = kept;
    else delete hooks[event];
  }
  out['hooks'] = hooks;
  return out;
}
