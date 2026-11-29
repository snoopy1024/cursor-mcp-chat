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

/** 认出「我们的」钩子：命令里指向 .../hooks/<三个文件之一>，不管装在哪、node 路径是什么 */
const OUR_HOOK_RE = /[\\/]hooks[\\/](claim|queued|stop)-hook\.js/;
const isOurHook = (e: unknown): boolean => !!e && typeof e === 'object' && OUR_HOOK_RE.test(String((e as HookEntry).command ?? ''));

export function buildHookEntries(t: SetupTarget): Array<{ event: string; entry: HookEntry }> {
  const base = (file: string) => `${quoteArg(t.nodePath)} ${quoteArg(hookPath(t, file))}`;
  return [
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
  // 先把旧的本应用钩子（不管指向哪个路径）全部摘掉，再按事件各加一条：重复运行 / 换了安装位置都不会留下重复或失效的条目
  for (const event of Object.keys(hooks)) {
    if (Array.isArray(hooks[event])) hooks[event] = (hooks[event] as unknown[]).filter((e) => !isOurHook(e));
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
