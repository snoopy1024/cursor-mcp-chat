import { jest } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type express from 'express';
import type { NextFunction, Request, Response as ExpressResponse } from 'express';
import { CursorUsageClient, normalizeCursorToken } from '../server/cursor-usage.js';
import { cursorUsageLocalOnly, registerCursorUsageRoutes } from '../server/routes/cursor-usage.js';
import { rangeStart } from '../server/usage-range.js';

const token = 'user_TEST123%3A%3Asynthetic.jwt.signature';

function fromResponses(respond: (url: URL, request: RequestInit) => unknown): CursorUsageClient {
  return new CursorUsageClient(async (input, request) => {
    const result = respond(input as URL, request ?? {});
    return result instanceof Response ? result : new Response(JSON.stringify(result));
  });
}

describe('Cursor dashboard usage', () => {
  test('uses the request quota when the same response set also exposes token-priced usage', async () => {
    const resetAt = '2026-12-19T05:26:00.000Z';
    const client = fromResponses((url, request) => {
      expect(url.origin).toBe('https://cursor.com');
      expect(request.redirect).toBe('manual');
      expect(new Headers(request.headers).get('cookie')).toBe(`WorkosCursorSessionToken=${token}`);
      if (url.pathname === '/api/usage') {
        expect(url.searchParams.get('user')).toBe('user_TEST123');
        return { 'gpt-4': { numRequests: 67, numRequestsTotal: 67, maxRequestUsage: 500 } };
      }
      expect(url.pathname).toBe('/api/usage-summary');
      return { billingCycleEnd: resetAt, individualUsage: { plan: { used: 268, limit: 2000, totalPercentUsed: 0.54 } } };
    });
    await expect(client.quota(token)).resolves.toEqual({ unit: 'requests', used: 67, limit: 500, resetAt: Date.parse(resetAt) });
  });

  test('uses the reported percentage when no request cap exists and preserves real zero', async () => {
    const client = fromResponses(url => url.pathname === '/api/usage'
      ? { 'gpt-4': { numRequestsTotal: 0, maxRequestUsage: null } }
      : { individualUsage: { plan: { used: 0, limit: 2000, totalPercentUsed: 0 } } });
    await expect(client.quota(token)).resolves.toEqual({ unit: 'percent', used: 0, limit: 100, resetAt: null });
  });

  test('reads usage by China-time week and reuses the supplied end across pages', async () => {
    const start = Date.parse('2026-11-22T16:00:00Z'); // 周一 00:00（中国时间）
    const end = Date.parse('2026-11-27T08:30:00Z');
    const client = fromResponses((url, request) => {
      expect(url.pathname).toBe('/api/dashboard/get-filtered-usage-events');
      expect(request.method).toBe('POST');
      expect(new Headers(request.headers).get('origin')).toBe('https://cursor.com');
      expect(JSON.parse(String(request.body))).toEqual({
        teamId: 0, startDate: String(start), endDate: String(end), page: 2, pageSize: 50
      });
      return { totalUsageEventsCount: 110, usageEventsDisplay: [
        { timestamp: String(end - 2000), model: 'test-model', kind: 'USAGE_EVENT_KIND_INCLUDED_IN_PRO', requestsCosts: 1,
          tokenUsage: { inputTokens: 12, outputTokens: 4, cacheReadTokens: 30, cacheWriteTokens: 3 } },
        { timestamp: String(end - 1000) },
        { timestamp: String(start - 1) }
      ] };
    });
    await expect(client.events(token, 2, end)).resolves.toEqual({
      range: 'week', start, end, total: 110, page: 2, hasMore: true, events: [
        { timestamp: end - 1000, model: '', kind: '', tokens: null, requests: null },
        { timestamp: end - 2000, model: 'test-model', kind: 'USAGE_EVENT_KIND_INCLUDED_IN_PRO', tokens: 49, requests: 1 }
      ]
    });
  });

  test.each([
    ['today', '2026-11-26T16:00:00Z'],
    ['month', '2026-10-31T16:00:00Z']
  ] as const)('queries the %s range from its China-time start', async (range, expectedStart) => {
    const end = Date.parse('2026-11-27T08:30:00Z');
    const client = fromResponses((_url, request) => {
      expect(JSON.parse(String(request.body))).toMatchObject({ startDate: String(Date.parse(expectedStart)), endDate: String(end) });
      return { totalUsageEventsCount: 0, usageEventsDisplay: [] };
    });
    await expect(client.events(token, 1, end, range)).resolves.toMatchObject({
      range, start: Date.parse(expectedStart), total: 0, hasMore: false, events: []
    });
  });

  describe('a period without any usage', () => {
    const end = Date.parse('2026-12-01T05:16:00Z'); // 中国时间 12/01 13:16：今天还没有任何记录
    const emptyToday = {
      range: 'today', start: Date.parse('2026-11-30T16:00:00Z'), end, total: 0, page: 1, hasMore: false, events: []
    };

    // Cursor 的接口按 protobuf JSON 输出：空数组和 0 会被省略，没有记录时整个响应就是 {}（真实抓到的）
    test.each([
      ['the empty object Cursor actually sends', {}],
      ['only a zero total', { totalUsageEventsCount: 0 }],
      ['only an empty list', { usageEventsDisplay: [] }],
      ['a null list', { usageEventsDisplay: null }],
      ['a zero total sent as a string', { totalUsageEventsCount: '0', usageEventsDisplay: [] }]
    ])('is an empty page, not a format error: %s', async (_name, body) => {
      await expect(fromResponses(() => body).events(token, 1, end, 'today')).resolves.toEqual(emptyToday);
    });

    test.each([
      ['fields it does not know', { unexpected: true }],
      ['a total without its list', { totalUsageEventsCount: 3 }],
      ['rows without a total', { usageEventsDisplay: [{ timestamp: String(end - 1) }] }],
      ['a list that is not an array', { usageEventsDisplay: 'oops', totalUsageEventsCount: 1 }]
    ])('still reports a changed format for %s', async (_name, body) => {
      await expect(fromResponses(() => body).events(token, 1, end, 'today'))
        .rejects.toMatchObject({ status: 502, message: 'Cursor 返回的用量明细格式有变' });
    });
  });

  test('sums every token class from the aggregated totals', async () => {
    const start = Date.parse('2026-11-22T16:00:00Z');
    const end = Date.parse('2026-11-27T08:30:00Z');
    const client = fromResponses((url, request) => {
      expect(url.pathname).toBe('/api/dashboard/get-aggregated-usage-events');
      expect(request.method).toBe('POST');
      expect(JSON.parse(String(request.body))).toEqual({ teamId: 0, startDate: String(start), endDate: String(end) });
      return { totalInputTokens: 10, totalOutputTokens: '200', totalCacheWriteTokens: 3000, totalCacheReadTokens: 40000, totalCostCents: 9 };
    });
    await expect(client.totals(token, start, end)).resolves.toEqual({ tokens: 43210 });
  });

  test('falls back to per-model totals and reports a changed totals format', async () => {
    const perModel = fromResponses(() => ({ aggregations: [
      { modelIntent: 'a', inputTokens: 1, outputTokens: 2, cacheWriteTokens: 3, cacheReadTokens: 4 },
      { modelIntent: 'b', inputTokens: 10, outputTokens: 20, cacheWriteTokens: 30, cacheReadTokens: 40 }
    ] }));
    await expect(perModel.totals(token, 1, 2)).resolves.toEqual({ tokens: 110 });
    const empty = fromResponses(() => ({ aggregations: [] }));
    await expect(empty.totals(token, 1, 2)).resolves.toEqual({ tokens: 0 });
    const changed = fromResponses(() => ({ unexpected: true }));
    await expect(changed.totals(token, 1, 2)).rejects.toMatchObject({ status: 502 });
  });

  test('rejects authentication redirects and invalid token header values', async () => {
    const client = fromResponses(() => new Response(null, { status: 302, headers: { Location: 'https://cursor.com/login' } }));
    await expect(client.quota(token)).rejects.toMatchObject({ status: 401 });
    expect(normalizeCursorToken(`WorkosCursorSessionToken=${token}`)).toBe(token);
    expect(() => normalizeCursorToken(`${token}\r\nCookie: other=value`)).toThrow();
    expect(() => normalizeCursorToken(`${token}; other=value`)).toThrow();
  });
});

describe('Cursor usage local settings', () => {
  test('stores only verified credentials with restricted permissions and never returns the token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-usage-test-'));
    const savedDir = process.env['MCP_FEEDBACK_DATA_DIR'];
    process.env['MCP_FEEDBACK_DATA_DIR'] = dir;
    const handlers = new Map<string, express.RequestHandler>();
    const register = (method: string) => (route: string, handler: express.RequestHandler) => {
      handlers.set(`${method} ${route}`, handler);
    };
    const stub = { use: () => {}, get: register('GET'), put: register('PUT'), delete: register('DELETE') };
    const client = fromResponses((url, request) => {
      if (!new Headers(request.headers).get('cookie')?.endsWith(token)) return new Response(null, { status: 401 });
      return url.pathname === '/api/usage-summary' ? { individualUsage: { plan: { totalPercentUsed: 23 } } } : {};
    });
    const file = path.join(dir, 'cursor-usage.token');

    async function settings(method: string, value?: string) {
      let statusCode = 200;
      let response: unknown;
      const res = {
        status(code: number) { statusCode = code; return this; },
        json(body: unknown) { response = body; return this; }
      };
      await handlers.get(`${method} /api/cursor-usage/settings`)!(
        { body: { token: value } } as Request, res as unknown as ExpressResponse, () => {}
      );
      return { statusCode, response };
    }

    try {
      registerCursorUsageRoutes(stub as unknown as express.Application, client);
      await expect(settings('GET')).resolves.toEqual({ statusCode: 200, response: { success: true, configured: false } });
      await expect(settings('PUT', token)).resolves.toEqual({
        statusCode: 200, response: { success: true, configured: true, quota: { unit: 'percent', used: 23, limit: 100, resetAt: null } }
      });
      expect(fs.readFileSync(file, 'utf8')).toBe(token);
      if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      await expect(settings('PUT', 'invalid.test.value.signature')).resolves.toMatchObject({ statusCode: 401 });
      expect(fs.readFileSync(file, 'utf8')).toBe(token);
      registerCursorUsageRoutes(stub as unknown as express.Application, client);
      await expect(settings('GET')).resolves.toEqual({ statusCode: 200, response: { success: true, configured: true } });
      await expect(settings('DELETE')).resolves.toEqual({ statusCode: 200, response: { success: true, configured: false } });
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      if (savedDir === undefined) delete process.env['MCP_FEEDBACK_DATA_DIR'];
      else process.env['MCP_FEEDBACK_DATA_DIR'] = savedDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function attempt(remoteAddress: string, headers: Record<string, string>) {
    const req = { socket: { remoteAddress }, get: (key: string) => headers[key] } as unknown as Request;
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    cursorUsageLocalOnly(req, res as unknown as ExpressResponse, next as NextFunction);
    return { res, next };
  }

  const headers = { host: 'localhost:18053', origin: 'http://localhost:18053', 'x-feedback-client': 'cursor-usage' };

  test('allows the same-origin app on loopback and prevents caching', () => {
    const { res, next } = attempt('::ffff:127.0.0.1', headers);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  test.each([
    ['192.0.2.8', headers],
    ['127.0.0.1', { ...headers, origin: 'https://untrusted.example' }],
    ['127.0.0.1', { ...headers, host: 'untrusted.example', origin: 'http://untrusted.example' }],
    ['127.0.0.1', { ...headers, 'sec-fetch-site': 'cross-site' }],
    ['127.0.0.1', { ...headers, 'x-feedback-client': '' }]
  ] as const)('blocks unintended callers from %s', (address, input) => {
    const { res, next } = attempt(address, input);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
});

describe('Cursor usage events route', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-usage-events-'));
  const savedDir = process.env['MCP_FEEDBACK_DATA_DIR'];

  beforeAll(() => {
    process.env['MCP_FEEDBACK_DATA_DIR'] = dir;
    fs.writeFileSync(path.join(dir, 'cursor-usage.token'), token);
  });

  afterAll(() => {
    if (savedDir === undefined) delete process.env['MCP_FEEDBACK_DATA_DIR'];
    else process.env['MCP_FEEDBACK_DATA_DIR'] = savedDir;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function setup(options: { totalsFail?: boolean; empty?: boolean } = {}) {
    const calls: string[] = [];
    const client = fromResponses((url, request) => {
      calls.push(url.pathname);
      if (url.pathname === '/api/dashboard/get-aggregated-usage-events') {
        if (options.totalsFail) return new Response(null, { status: 500 });
        // 没有记录时 Cursor 返回的统计：没有任何 Token 字段（真实抓到的形状）
        return options.empty ? { totalRequestCost: 0, startDate: '0' }
          : { totalInputTokens: 1, totalOutputTokens: 2, totalCacheWriteTokens: 3, totalCacheReadTokens: 4 };
      }
      if (options.empty) return {}; // 没有记录时 Cursor 的明细响应就是空对象
      const { endDate } = JSON.parse(String(request.body)) as { endDate: string };
      return { totalUsageEventsCount: 1, usageEventsDisplay: [
        { timestamp: String(Number(endDate) - 1), model: 'm', tokenUsage: { inputTokens: 5 } }
      ] };
    });
    const handlers = new Map<string, express.RequestHandler>();
    const register = (method: string) => (route: string, handler: express.RequestHandler) => {
      handlers.set(`${method} ${route}`, handler);
    };
    const stub = { use: () => {}, get: register('GET'), put: register('PUT'), delete: register('DELETE') };
    registerCursorUsageRoutes(stub as unknown as express.Application, client);

    async function events(query: Record<string, string>) {
      let statusCode = 200;
      let response: Record<string, unknown> = {};
      const res = {
        status(code: number) { statusCode = code; return this; },
        json(body: Record<string, unknown>) { response = body; return this; }
      };
      await handlers.get('GET /api/cursor-usage/events')!({ query } as unknown as Request, res as unknown as ExpressResponse, () => {});
      return { statusCode, response };
    }
    const count = (pathname: string) => calls.filter(call => call === pathname).length;
    return { events, count };
  }

  const aggregated = '/api/dashboard/get-aggregated-usage-events';

  test('first page carries the token total, later pages do not ask for it again', async () => {
    const { events, count } = setup();
    const first = await events({ range: 'today' });
    expect(first.statusCode).toBe(200);
    expect(first.response).toMatchObject({ success: true, range: 'today', page: 1, tokens: 10 });
    expect(count(aggregated)).toBe(1);

    const second = await events({ range: 'today', page: '2', end: String(first.response['end']) });
    expect(second.statusCode).toBe(200);
    expect(second.response).not.toHaveProperty('tokens');
    expect(count(aggregated)).toBe(1);
  });

  test('reuses the total for a short time, and fresh=1 recounts', async () => {
    const { events, count } = setup();
    await events({ range: 'month' });
    await events({ range: 'month' });
    expect(count(aggregated)).toBe(1);
    await events({ range: 'month', fresh: '1' });
    expect(count(aggregated)).toBe(2);
    await events({ range: 'today' });
    expect(count(aggregated)).toBe(3);
  });

  test('keeps the list when the token total fails, and does not cache the failure', async () => {
    const { events, count } = setup({ totalsFail: true });
    const result = await events({ range: 'week' });
    expect(result.statusCode).toBe(200);
    expect(result.response).toMatchObject({ success: true, tokens: null });
    expect((result.response['events'] as unknown[]).length).toBe(1);
    await events({ range: 'week' });
    expect(count(aggregated)).toBe(2);
  });

  // 回归：今天 / 本周 / 本月还没有任何记录时，弹窗曾显示“Cursor 返回的用量明细格式有变”和“—”
  test.each([
    ['when the totals request has no token fields', false],
    ['even when the totals request fails', true]
  ])('a period without usage is an empty list with 0 tokens, not an error %s', async (_name, totalsFail) => {
    const { events } = setup({ empty: true, totalsFail });
    const result = await events({ range: 'today' });
    expect(result.statusCode).toBe(200);
    expect(result.response).toMatchObject({ success: true, range: 'today', page: 1, total: 0, hasMore: false, tokens: 0, events: [] });
  });

  test('defaults to the week range and rejects invalid ranges, pages and stale ends', async () => {
    const { events } = setup();
    await expect(events({})).resolves.toMatchObject({ statusCode: 200, response: { range: 'week' } });
    await expect(events({ range: 'year' })).resolves.toMatchObject({ statusCode: 400 });
    await expect(events({ range: 'today', page: '0' })).resolves.toMatchObject({ statusCode: 400 });
    await expect(events({ range: 'today', end: String(Date.now() + 60_000) })).resolves.toMatchObject({ statusCode: 400 });
    await expect(events({ range: 'today', page: '2', end: String(rangeStart('today', Date.now()) - 1) }))
      .resolves.toMatchObject({ statusCode: 400 });
  });
});
