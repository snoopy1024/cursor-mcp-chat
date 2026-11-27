/**
 * 读取 Cursor 里某个对话的标题
 *
 * MCP 协议里 Cursor 不会告诉工具“这是哪个对话、叫什么”。但 Cursor 在本机的状态库里
 * 记着每个对话的名字：globalStorage/state.vscdb 的 cursorDiskKV 表，
 * key = composerData:<对话ID>，value(JSON).name = 对话标题。
 * 对话 ID 由钩子（beforeMCPExecution 的 conversation_id）提供。
 *
 * 只读、只取这一个字段；任何失败（没装 sqlite3、库被锁、没有这个对话、标题还没生成）都返回 undefined，
 * 调用方回退到 AI 传的 title。
 */

import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const CONVERSATION_ID_RE = /^[0-9A-Za-z-]{8,64}$/;
const QUERY_TIMEOUT_MS = 3000;
const MAX_TITLE_LEN = 80;

export function cursorStateDbPath(): string | undefined {
  const env = process.env['MCP_FEEDBACK_CURSOR_DB'];
  if (env) return env;
  const home = os.homedir();
  const candidates =
    process.platform === 'darwin'
      ? [path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb')]
      : process.platform === 'win32'
        ? [path.join(process.env['APPDATA'] || path.join(home, 'AppData', 'Roaming'), 'Cursor', 'User', 'globalStorage', 'state.vscdb')]
        : [path.join(process.env['XDG_CONFIG_HOME'] || path.join(home, '.config'), 'Cursor', 'User', 'globalStorage', 'state.vscdb')];
  return candidates.find((p) => fs.existsSync(p));
}

function cleanTitle(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const t = raw.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, MAX_TITLE_LEN) : undefined;
}

/** 方式一：系统自带的 sqlite3 命令（macOS 自带；Linux 多数发行版有） */
function queryWithCli(db: string, conversationId: string): Promise<string | undefined> {
  const sql = `select json_extract(cast(value as text), '$.name') from cursorDiskKV where key = 'composerData:${conversationId}';`;
  return new Promise((resolve) => {
    execFile('sqlite3', ['-readonly', '-cmd', '.timeout 2000', db, sql], { timeout: QUERY_TIMEOUT_MS }, (err, stdout) => {
      resolve(err ? undefined : cleanTitle(String(stdout)));
    });
  });
}

/** 方式二：Node 22.5+ 自带的 node:sqlite（没有 sqlite3 命令时的后备，Windows 常见） */
async function queryWithNodeSqlite(db: string, conversationId: string): Promise<string | undefined> {
  try {
    const mod = (await import('node:sqlite' as string)) as {
      DatabaseSync: new (p: string, o: { readOnly: boolean }) => {
        prepare(sql: string): { get(...args: unknown[]): Record<string, unknown> | undefined };
        close(): void;
      };
    };
    const handle = new mod.DatabaseSync(db, { readOnly: true });
    try {
      const row = handle
        .prepare("select json_extract(cast(value as text), '$.name') as name from cursorDiskKV where key = ?")
        .get(`composerData:${conversationId}`);
      return cleanTitle(row?.['name']);
    } finally {
      handle.close();
    }
  } catch {
    return undefined;
  }
}

export async function lookupChatName(conversationId: string, dbPath: string | undefined = cursorStateDbPath()): Promise<string | undefined> {
  if (!dbPath || !CONVERSATION_ID_RE.test(conversationId) || !fs.existsSync(dbPath)) return undefined;
  return (await queryWithCli(dbPath, conversationId)) ?? (await queryWithNodeSqlite(dbPath, conversationId));
}
