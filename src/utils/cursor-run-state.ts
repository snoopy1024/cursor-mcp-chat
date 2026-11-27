/**
 * 读取 Cursor 里某个对话“这一轮还在不在跑”
 *
 * Cursor 把每个对话的实时状态记在本机状态库（和对话标题同一张表）：
 *   cursorDiskKV 的 composerData:<对话ID>，value(JSON) 里
 *   - unfinishedRunAt                      有值 = 这一轮 Agent 还没结束；没有 = 已结束 / 被终止
 *   - conversationCheckpointLastUpdatedAt  Agent 每走一步都会刷新
 *
 * 不用 status 字段：实测两个正在运行的对话它也是 "aborted"，不可靠。
 *
 * 只读、只取这两个字段；任何失败（没装 sqlite3、库被锁、没有这个对话）都返回 undefined = 不知道，
 * 调用方不应据此改任何状态。
 */

import { execFile } from 'child_process';
import fs from 'fs';
import { cursorStateDbPath } from './cursor-chat.js';

const CONVERSATION_ID_RE = /^[0-9A-Za-z-]{8,64}$/;
const QUERY_TIMEOUT_MS = 3000;

export interface CursorRunState {
  /** Cursor 里这个对话的这一轮 Agent 是否还没结束 */
  running: boolean;
  /** Agent 最近一次落检查点的时间（毫秒时间戳）；没有记录为 undefined */
  checkpointAt: number | undefined;
}

// 一行：「unfinishedRunAt|checkpointAt」，空值为空串；没有这条记录时整个输出为空
const COLUMNS =
  "ifnull(json_extract(cast(value as text), '$.unfinishedRunAt'), '') || '|' || " +
  "ifnull(json_extract(cast(value as text), '$.conversationCheckpointLastUpdatedAt'), '')";

/** 纯函数：解析查询输出。没有这条记录（空输出）/ 格式不对 → undefined */
export function parseRunState(raw: string | undefined): CursorRunState | undefined {
  const line = (raw ?? '').trim();
  if (!line.includes('|')) return undefined;
  const [unfinished = '', checkpoint = ''] = line.split('|');
  const unfinishedAt = Number(unfinished);
  const checkpointAt = Number(checkpoint);
  return {
    running: unfinished !== '' && Number.isFinite(unfinishedAt) && unfinishedAt > 0,
    checkpointAt: checkpoint !== '' && Number.isFinite(checkpointAt) && checkpointAt > 0 ? checkpointAt : undefined,
  };
}

/** 方式一：系统自带的 sqlite3 命令 */
function queryWithCli(db: string, conversationId: string): Promise<string | undefined> {
  const sql = `select ${COLUMNS} from cursorDiskKV where key = 'composerData:${conversationId}';`;
  return new Promise((resolve) => {
    execFile('sqlite3', ['-readonly', '-cmd', '.timeout 2000', db, sql], { timeout: QUERY_TIMEOUT_MS }, (err, stdout) => {
      resolve(err ? undefined : String(stdout));
    });
  });
}

/** 方式二：Node 22.5+ 自带的 node:sqlite（没有 sqlite3 命令时的后备） */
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
        .prepare(`select ${COLUMNS} as r from cursorDiskKV where key = ?`)
        .get(`composerData:${conversationId}`);
      return typeof row?.['r'] === 'string' ? row['r'] : undefined;
    } finally {
      handle.close();
    }
  } catch {
    return undefined;
  }
}

export async function lookupRunState(
  conversationId: string,
  dbPath: string | undefined = cursorStateDbPath()
): Promise<CursorRunState | undefined> {
  if (!dbPath || !CONVERSATION_ID_RE.test(conversationId) || !fs.existsSync(dbPath)) return undefined;
  return parseRunState((await queryWithCli(dbPath, conversationId)) ?? (await queryWithNodeSqlite(dbPath, conversationId)));
}
