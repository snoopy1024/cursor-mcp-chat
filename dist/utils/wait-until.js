/**
 * 轮询等待某个条件成立，最多等 timeoutMs 毫秒。
 * 条件在期限内成立返回 true，否则返回 false。
 */
export async function waitUntil(predicate, timeoutMs, stepMs = 500) {
    if (predicate())
        return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const remaining = deadline - Date.now();
        await new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.min(stepMs, remaining))));
        if (predicate())
            return true;
    }
    return predicate();
}
//# sourceMappingURL=wait-until.js.map