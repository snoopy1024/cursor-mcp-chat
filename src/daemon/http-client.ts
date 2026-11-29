/**
 * 调后台内部接口的最小 HTTP 客户端（走 127.0.0.1）。
 *
 * 不用全局 fetch：它对「迟迟不回响应头」有 5 分钟的内置超时，而长轮询（wait_feedback）一挂就是 20 分钟。
 */

import http from 'http';
import { TOKEN_HEADER } from './protocol.js';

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

export class AbortedError extends Error {
  override name = 'AbortError';
  constructor() {
    super('请求已取消');
  }
}

export function callDaemon<T>(
  target: CallTarget,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  options: CallOptions = {}
): Promise<CallResult<T>> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new AbortedError());
      return;
    }
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      {
        host: '127.0.0.1',
        port: target.port,
        path,
        method,
        agent: false,
        headers: {
          [TOKEN_HEADER]: target.token,
          ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', cleanupAndReject);
        // 连接中途断了（后台退出）：'end' 不会来，只有 'close' 且没读完
        res.on('close', () => {
          if (!res.complete) cleanupAndReject(Object.assign(new Error('连接被后台中断'), { code: 'ECONNRESET' }));
        });
        res.on('end', () => {
          cleanup();
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: T | undefined;
          try {
            parsed = text ? (JSON.parse(text) as T) : undefined;
          } catch {
            parsed = undefined;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      }
    );

    const onAbort = (): void => {
      req.destroy();
      cleanupAndReject(new AbortedError());
    };
    const cleanup = (): void => options.signal?.removeEventListener('abort', onAbort);
    function cleanupAndReject(error: Error): void {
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
