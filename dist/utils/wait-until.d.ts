/**
 * 轮询等待某个条件成立，最多等 timeoutMs 毫秒。
 * 条件在期限内成立返回 true，否则返回 false。
 */
export declare function waitUntil(predicate: () => boolean, timeoutMs: number, stepMs?: number): Promise<boolean>;
//# sourceMappingURL=wait-until.d.ts.map