/**
 * 调后台内部接口的最小 HTTP 客户端（走 127.0.0.1）。
 *
 * 不用全局 fetch：它对「迟迟不回响应头」有 5 分钟的内置超时，而长轮询（wait_feedback）一挂就是 20 分钟。
 */
export interface CallTarget {
    port: number;
    token: string;
}
export interface CallOptions {
    /** 取消请求（Cursor 里点了停止）：会立刻断开连接，后台据此知道这次等待被取消了 */
    signal?: AbortSignal | undefined;
    /** 整个请求的无活动超时（毫秒）；不传 = 不限 */
    timeoutMs?: number | undefined;
}
export interface CallResult<T> {
    status: number;
    /** 响应不是合法 JSON 时为 undefined */
    body: T | undefined;
}
export declare class AbortedError extends Error {
    name: string;
    constructor();
}
export declare function callDaemon<T>(target: CallTarget, method: 'GET' | 'POST', path: string, body?: unknown, options?: CallOptions): Promise<CallResult<T>>;
