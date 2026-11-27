/**
 * 对话认领：把“这次 collect_feedback 来自哪个 Cursor 对话”从钩子传给 MCP 服务
 *
 * MCP 请求里没有对话信息，但 Cursor 的 beforeMCPExecution 钩子在工具真正执行之前一定会先跑完，
 * 而且钩子能拿到 conversation_id。所以：
 *   钩子：算出这次调用参数的指纹 → 写一个认领文件（带对话 ID 和对话标题）
 *   服务：收到 collect_feedback 时用同样的指纹取走认领 → 知道调用方是哪个对话
 *
 * 每个认领一个文件（claims/<指纹>-<时间>-<随机>.json）：写入、取走都是单文件操作，不需要锁，
 * 多个对话同时汇报也不会互相覆盖。
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getDataDir } from './data-dir.js';

export interface ConversationClaim {
  conversationId: string;
  chatName?: string | undefined;
}

/** 认领的有效期：钩子跑完到服务收到调用，正常只隔几十毫秒 */
const CLAIM_TTL_MS = 15_000;
/** 参数指纹对不上时（Cursor 对参数做了改动），只在“恰好只有一个新鲜认领”时才采信 */
const LOOSE_WINDOW_MS = 8_000;

const claimsDir = (): string => path.join(getDataDir(), 'claims');

/** 参数的稳定指纹：键排序后再哈希，钩子和服务两边算出来一样 */
export function claimKey(args: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, val]) => [k, normalize(val)])
      );
    }
    return typeof v === 'string' ? v.trim() : v;
  };
  return crypto.createHash('sha1').update(JSON.stringify(normalize(args))).digest('hex').slice(0, 16);
}

interface ClaimFile {
  key: string;
  ts: number;
  claim: ConversationClaim;
}

function listClaims(): { file: string; data: ClaimFile }[] {
  const dir = claimsDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const now = Date.now();
  const out: { file: string; data: ClaimFile }[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as ClaimFile;
      if (now - data.ts > CLAIM_TTL_MS * 4) {
        fs.rmSync(file, { force: true }); // 顺手清掉过期的
        continue;
      }
      out.push({ file, data });
    } catch {
      /* 正在写入或已被别人取走 */
    }
  }
  return out;
}

export const ConversationClaims = {
  put(key: string, claim: ConversationClaim): void {
    const dir = claimsDir();
    fs.mkdirSync(dir, { recursive: true });
    const ts = Date.now();
    const file = path.join(dir, `${key}-${ts}-${crypto.randomBytes(3).toString('hex')}.json`);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ key, ts, claim } satisfies ClaimFile), 'utf8');
    fs.renameSync(tmp, file);
  },

  /** 取走一个认领（取走即删除，同一个认领只会被一次调用用掉） */
  take(key: string): ConversationClaim | undefined {
    const now = Date.now();
    const fresh = listClaims()
      .filter((c) => now - c.data.ts <= CLAIM_TTL_MS)
      .sort((a, b) => b.data.ts - a.data.ts);

    const exact = fresh.find((c) => c.data.key === key);
    const loose = fresh.filter((c) => now - c.data.ts <= LOOSE_WINDOW_MS);
    const picked = exact ?? (loose.length === 1 ? loose[0] : undefined);
    if (!picked) return undefined;

    try {
      fs.unlinkSync(picked.file); // 别的进程先取走了就会失败 → 当作没拿到
    } catch {
      return undefined;
    }
    return picked.data.claim;
  },
};
