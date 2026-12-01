import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { getDataDir } from '../../utils/data-dir.js';
import { CursorUsageClient, CursorUsageError, normalizeCursorToken, type CursorQuota } from '../cursor-usage.js';
import { parseUsageRange, rangeStart } from '../usage-range.js';
import { isLoopbackAddress } from './paths.js';

const SUMMARY_CACHE_MS = 45_000;
const TOTALS_CACHE_MS = 30_000;
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const prefix = '/api/cursor-usage';

function readToken(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function saveToken(file: string, token: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, token, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export const cursorUsageLocalOnly: express.RequestHandler = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const host = req.get('host') ?? '';
  const origin = req.get('origin');
  const site = req.get('sec-fetch-site');
  const local = isLoopbackAddress(req.socket.remoteAddress) && LOCAL_HOST.test(host);
  if (!local || req.get('x-feedback-client') !== 'cursor-usage' ||
      (origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`) ||
      (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    res.status(403).json({ success: false, error: '请在运行 MCP-CHAT 的电脑上通过 localhost 打开页面' });
    return;
  }
  next();
};

type Handler = (req: express.Request) => unknown | Promise<unknown>;

function json(handler: Handler): express.RequestHandler {
  return async (req, res) => {
    try {
      res.json({ success: true, ...await handler(req) as object });
    } catch (error) {
      if (error instanceof CursorUsageError) {
        res.status(error.status).json({ success: false, error: error.message });
      } else {
        res.status(500).json({ success: false, error: '无法读写本机的 Cursor 用量设置' });
      }
    }
  };
}

export function registerCursorUsageRoutes(app: express.Application, client = new CursorUsageClient()): void {
  const tokenFile = path.join(getDataDir(), 'cursor-usage.token');
  let change = 0;
  let cache: { token: string; expires: number; result: Promise<CursorQuota | null> } | undefined;
  let totalsCache: { token: string; entries: Map<string, { expires: number; tokens: Promise<number> }> } | undefined;

  function requireToken(): string {
    const token = readToken(tokenFile);
    if (!token) throw new CursorUsageError(409, '请先在设置中配置 Cursor 账号');
    return token;
  }

  function checkCurrentToken(token: string): void {
    if (readToken(tokenFile) !== token) throw new CursorUsageError(409, 'Cursor 账号已更换，请刷新用量');
  }

  app.use(prefix, cursorUsageLocalOnly);

  app.get(`${prefix}/settings`, json(() => ({ configured: !!readToken(tokenFile) })));

  app.put(`${prefix}/settings`, json(async req => {
    const token = normalizeCursorToken(req.body?.token);
    const previous = readToken(tokenFile);
    const attempt = ++change;
    const quota = await client.quota(token);
    if (change !== attempt || readToken(tokenFile) !== previous) {
      throw new CursorUsageError(409, 'Cursor 设置已更改，请重新打开设置');
    }
    saveToken(tokenFile, token);
    cache = { token, expires: Date.now() + SUMMARY_CACHE_MS, result: Promise.resolve(quota) };
    return { configured: true, quota };
  }));

  app.delete(`${prefix}/settings`, json(() => {
    ++change;
    fs.rmSync(tokenFile, { force: true });
    cache = undefined;
    totalsCache = undefined;
    return { configured: false };
  }));

  app.get(`${prefix}/summary`, json(async req => {
    const token = requireToken();
    const now = Date.now();
    if (cache?.token !== token || cache.expires <= now || req.query['fresh'] === '1') {
      const result = client.quota(token);
      cache = { token, expires: now + SUMMARY_CACHE_MS, result };
      void result.catch(() => {
        if (cache?.result === result) cache = undefined;
      });
    }
    const quota = await cache.result;
    checkCurrentToken(token);
    return { quota };
  }));

  /** Token 总数要多等一个请求；30 秒内同一时间段复用结果，“刷新”按钮（fresh=1）强制重新统计 */
  function totalTokens(token: string, key: string, start: number, end: number, fresh: boolean): Promise<number> {
    if (totalsCache?.token !== token) totalsCache = { token, entries: new Map() };
    const entries = totalsCache.entries;
    const hit = entries.get(key);
    if (hit && hit.expires > end && !fresh) return hit.tokens;
    const tokens = client.totals(token, start, end).then(totals => totals.tokens);
    entries.set(key, { expires: end + TOTALS_CACHE_MS, tokens });
    tokens.catch(() => {
      if (entries.get(key)?.tokens === tokens) entries.delete(key);
    });
    return tokens;
  }

  app.get(`${prefix}/events`, json(async req => {
    const page = req.query['page'] === undefined ? 1 : Number(req.query['page']);
    const range = req.query['range'] === undefined ? 'week' : parseUsageRange(req.query['range']);
    const now = Date.now();
    const end = req.query['end'] === undefined ? now : Number(req.query['end']);
    if (!range || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(end) || end > now ||
        end < rangeStart(range, now)) {
      throw new CursorUsageError(400, '明细时间范围或页码失效，请刷新用量');
    }
    const token = requireToken();
    const start = rangeStart(range, end);
    // 第一页同时统计 Token 总数；统计失败不影响明细（总数显示为空）
    const tokens = page === 1
      ? totalTokens(token, `${range}:${start}`, start, end, req.query['fresh'] === '1').catch(() => null)
      : undefined;
    const result = await client.events(token, page, end, range);
    checkCurrentToken(token);
    // 这段时间一条记录都没有：Token 一定是 0，不用等统计结果（没有记录时统计接口返回的是另一种形状，会被当成解析失败）
    return tokens ? { ...result, tokens: result.total === 0 ? 0 : await tokens } : result;
  }));
}
