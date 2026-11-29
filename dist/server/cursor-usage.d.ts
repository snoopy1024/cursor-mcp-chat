import { type UsageRange } from './usage-range.js';
type Fetch = typeof globalThis.fetch;
export declare class CursorUsageError extends Error {
    readonly status: number;
    constructor(status: number, message: string);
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
export declare function normalizeCursorToken(input: unknown): string;
export declare class CursorUsageClient {
    private readonly fetch;
    constructor(fetch?: Fetch);
    private request;
    quota(token: string): Promise<CursorQuota | null>;
    /** 指定时间段内消耗的 Token 总数（输入 + 输出 + 缓存读写），一次请求，不用翻页累加 */
    totals(token: string, start: number, end: number): Promise<CursorUsageTotals>;
    events(token: string, page: number, end: number, range?: UsageRange): Promise<CursorUsagePage>;
}
export {};
