/**
 * 调后台内部接口的最小 HTTP 客户端（走 127.0.0.1）。
 *
 * 不用全局 fetch：它对「迟迟不回响应头」有 5 分钟的内置超时，而长轮询（wait_feedback）一挂就是 20 分钟。
 */
import http from 'http';
import { TOKEN_HEADER } from './protocol.js';
export class AbortedError extends Error {
    name = 'AbortError';
    constructor() {
        super('请求已取消');
    }
}
export function callDaemon(target, method, path, body, options = {}) {
    return new Promise((resolve, reject) => {
        if (options.signal?.aborted) {
            reject(new AbortedError());
            return;
        }
        const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
        const req = http.request({
            host: '127.0.0.1',
            port: target.port,
            path,
            method,
            agent: false,
            headers: {
                [TOKEN_HEADER]: target.token,
                ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {})
            }
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('error', cleanupAndReject);
            // 连接中途断了（后台退出）：'end' 不会来，只有 'close' 且没读完
            res.on('close', () => {
                if (!res.complete)
                    cleanupAndReject(Object.assign(new Error('连接被后台中断'), { code: 'ECONNRESET' }));
            });
            res.on('end', () => {
                cleanup();
                const text = Buffer.concat(chunks).toString('utf8');
                let parsed;
                try {
                    parsed = text ? JSON.parse(text) : undefined;
                }
                catch {
                    parsed = undefined;
                }
                resolve({ status: res.statusCode ?? 0, body: parsed });
            });
        });
        const onAbort = () => {
            req.destroy();
            cleanupAndReject(new AbortedError());
        };
        const cleanup = () => options.signal?.removeEventListener('abort', onAbort);
        function cleanupAndReject(error) {
            cleanup();
            reject(error);
        }
        options.signal?.addEventListener('abort', onAbort, { once: true });
        if (options.timeoutMs !== undefined) {
            req.setTimeout(options.timeoutMs, () => req.destroy(Object.assign(new Error('后台没有响应'), { code: 'ETIMEDOUT' })));
        }
        req.on('error', cleanupAndReject);
        req.end(payload);
    });
}
