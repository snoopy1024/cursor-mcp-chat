import { rangeStart, type UsageRange } from './usage-range.js';

const CURSOR_ORIGIN = 'https://cursor.com';
const COOKIE_NAME = 'WorkosCursorSessionToken';
const REQUEST_TIMEOUT_MS = 10_000;
const PAGE_SIZE = 50;

type Fields = Record<string, unknown>;
type Fetch = typeof globalThis.fetch;

export class CursorUsageError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export interface CursorQuota {
  unit: 'requests' | 'percent';
  used: number;
  limit: number;
  resetAt: number | null;
}

export interface CursorUsageEvent {
  timestamp: number;
  model: string;
  kind: string;
  tokens: number | null;
  requests: number | null;
}

export interface CursorUsagePage {
  range: UsageRange;
  start: number;
  end: number;
  total: number;
  page: number;
  hasMore: boolean;
  events: CursorUsageEvent[];
}

export interface CursorUsageTotals {
  tokens: number;
}

const TOKEN_FIELDS = ['inputTokens', 'outputTokens', 'cacheWriteTokens', 'cacheReadTokens'];

const fields = (value: unknown): Fields =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};

function number(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function timestamp(value: unknown): number | undefined {
  const parsed = number(value) ?? (typeof value === 'string' ? Date.parse(value) : NaN);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 8.64e15 ? parsed : undefined;
}

export function normalizeCursorToken(input: unknown): string {
  const token = typeof input === 'string' ? input.trim().replace(/^WorkosCursorSessionToken=/i, '') : '';
  if (!/^[A-Za-z0-9._~:%+-]{20,8192}$/.test(token)) {
    throw new CursorUsageError(400, '请输入 WorkosCursorSessionToken 的值');
  }
  return token;
}

function workosUser(token: string): string | undefined {
  // 旧版次数接口以 WorkOS 用户 ID 为参数。只从用户提供的 Cookie 读取其前缀。
  return /^(user_[A-Za-z0-9]+)(?:::|%3a%3a)/i.exec(token)?.[1];
}

function parseEvent(value: unknown): CursorUsageEvent | undefined {
  const event = fields(value);
  const time = timestamp(event['timestamp']);
  if (!time) return;
  const usage = fields(event['tokenUsage']);
  const counts = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
    .map(key => number(usage[key])).filter((count): count is number => count !== undefined);
  return {
    timestamp: time,
    model: typeof event['model'] === 'string' ? event['model'] : '',
    kind: typeof event['kind'] === 'string' ? event['kind'] : '',
    tokens: number(event['totalTokens']) ?? number(usage['totalTokens']) ??
      (counts.length ? counts.reduce((sum, count) => sum + count, 0) : null),
    requests: number(event['requestCount']) ?? number(event['requestsCosts']) ?? null
  };
}

/**
 * 把明细接口的响应拆成（记录, 总数）。
 * Cursor 的接口按 protobuf JSON 输出：空数组和 0 都会被省略，所以这段时间没有任何记录时，
 * 响应就是 `{}`（或只剩其中一个字段）——这是正常的“没有用量”，不是格式变了。
 * 只有字段对不上（不认识的字段、有记录却缺总数、列表不是数组……）才算格式有变。
 */
function readEventsPayload(data: Fields): { rows: unknown[]; count: number } {
  const list = data['usageEventsDisplay'];
  const count = number(data['totalUsageEventsCount']);
  if (Array.isArray(list) && count !== undefined) return { rows: list, count };

  const recognized = 'usageEventsDisplay' in data || 'totalUsageEventsCount' in data || !Object.keys(data).length;
  const noRows = list == null || (Array.isArray(list) && !list.length);
  if (recognized && noRows && !count) return { rows: [], count: 0 };
  throw new CursorUsageError(502, 'Cursor 返回的用量明细格式有变');
}

export class CursorUsageClient {
  constructor(private readonly fetch: Fetch = globalThis.fetch) {}

  private async request(token: string, path: string, body?: Fields): Promise<Fields> {
    const headers: Record<string, string> = { Accept: 'application/json', Cookie: `${COOKIE_NAME}=${token}` };
    const options: RequestInit = { headers, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Origin'] = CURSOR_ORIGIN;
      options.method = 'POST';
      options.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await this.fetch(new URL(path, CURSOR_ORIGIN), options);
    } catch {
      throw new CursorUsageError(502, '暂时无法连接 Cursor，请稍后重试');
    }
    if (response.status === 401 || response.status === 403 || response.status === 302 || response.status === 307) {
      throw new CursorUsageError(401, 'Cursor 登录已失效，请在设置中更新 Token');
    }
    if (response.status === 429) throw new CursorUsageError(429, 'Cursor 请求过于频繁，请稍后重试');
    if (!response.ok) throw new CursorUsageError(502, 'Cursor 暂时无法返回用量数据');
    try {
      const data = fields(await response.json());
      if (data['error'] === 'not_authenticated') {
        throw new CursorUsageError(401, 'Cursor 登录已失效，请在设置中更新 Token');
      }
      return data;
    } catch (error) {
      if (error instanceof CursorUsageError) throw error;
      throw new CursorUsageError(502, 'Cursor 返回的用量数据格式有变');
    }
  }

  async quota(token: string): Promise<CursorQuota | null> {
    const user = workosUser(token);
    const query = user ? `?user=${encodeURIComponent(user)}` : '';
    const [summary, legacy] = await Promise.allSettled([
      this.request(token, '/api/usage-summary'),
      this.request(token, `/api/usage${query}`)
    ]);

    const current = summary.status === 'fulfilled' ? summary.value : {};
    const requestQuota = fields(legacy.status === 'fulfilled' ? legacy.value['gpt-4'] : undefined);
    const used = number(requestQuota['numRequestsTotal']) ?? number(requestQuota['numRequests']);
    const limit = number(requestQuota['maxRequestUsage']);
    const resetAt = timestamp(current['billingCycleEnd']) ?? null;
    if (used !== undefined && limit !== undefined && limit > 0) return { unit: 'requests', used, limit, resetAt };

    const plan = fields(fields(current['individualUsage'])['plan']);
    const percent = number(plan['totalPercentUsed']);
    if (plan['enabled'] !== false && percent !== undefined) return { unit: 'percent', used: percent, limit: 100, resetAt };
    if (summary.status === 'rejected') throw summary.reason;
    if (!('individualUsage' in current) && !('membershipType' in current)) {
      throw new CursorUsageError(502, 'Cursor 返回的额度数据格式有变');
    }
    return null;
  }

  /** 指定时间段内消耗的 Token 总数（输入 + 输出 + 缓存读写），一次请求，不用翻页累加 */
  async totals(token: string, start: number, end: number): Promise<CursorUsageTotals> {
    const data = await this.request(token, '/api/dashboard/get-aggregated-usage-events', {
      teamId: 0, startDate: String(start), endDate: String(end)
    });
    const totals = ['totalInputTokens', 'totalOutputTokens', 'totalCacheWriteTokens', 'totalCacheReadTokens']
      .map(key => number(data[key]));
    if (totals.some(value => value !== undefined)) {
      return { tokens: totals.reduce<number>((sum, value) => sum + (value ?? 0), 0) };
    }
    const models = data['aggregations'];
    if (Array.isArray(models)) {
      const tokens = models.reduce<number>((sum, model) => sum + TOKEN_FIELDS.reduce(
        (inner, key) => inner + (number(fields(model)[key]) ?? 0), 0), 0);
      return { tokens };
    }
    throw new CursorUsageError(502, 'Cursor 返回的用量统计格式有变');
  }

  async events(token: string, page: number, end: number, range: UsageRange = 'week'): Promise<CursorUsagePage> {
    const start = rangeStart(range, end);
    const data = await this.request(token, '/api/dashboard/get-filtered-usage-events', {
      teamId: 0, startDate: String(start), endDate: String(end), page, pageSize: PAGE_SIZE
    });
    const { rows, count } = readEventsPayload(data);
    const events = rows.map(parseEvent).filter((event): event is CursorUsageEvent =>
      !!event && event.timestamp >= start && event.timestamp <= end);
    events.sort((a, b) => b.timestamp - a.timestamp);
    return { range, start, end, total: count, page, events, hasMore: rows.length > 0 && page * PAGE_SIZE < count };
  }
}
