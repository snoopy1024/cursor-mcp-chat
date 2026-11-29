/**
 * 默认的反馈后端：把工具调用转发给后台服务（唯一占着聊天页端口的进程）。
 *
 * 本进程不监听任何端口。后台没起来就拉起它；后台中途没了（崩溃 / 空闲退出 / 被换成新版本）就重新找、必要时重新拉起，重试一次。
 */

import { MCPError, type Config, type FeedbackSessionSnapshot } from '../types/index.js';
import type { CreateSessionOptions, FeedbackBackend } from '../server/feedback-backend.js';
import type { PendingInstruction } from '../utils/pending-instruction-store.js';
import { logger } from '../utils/logger.js';
import { AbortedError, callDaemon, type CallResult } from './http-client.js';
import { ensureDaemon, type DaemonConnection } from './launcher.js';
import {
  INTERNAL_PREFIX,
  type CreateSessionRequest,
  type TakePendingRequest,
  type TakePendingResponse,
  type WaitRequest
} from './protocol.js';

/** 等待请求比服务端的等待时长多留的余量：后台一直不回话（卡死）时，不会无限挂着 */
const WAIT_SLACK_MS = 60_000;

const CONNECTION_LOST_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'DAEMON_UNAUTHORIZED']);

function isConnectionLost(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && CONNECTION_LOST_CODES.has(code);
}

export class DaemonBackend implements FeedbackBackend {
  private conn: DaemonConnection | undefined;
  private connecting: Promise<DaemonConnection> | undefined;

  /**
   * @param clientKey 这个 MCP 进程（= 这个 Cursor 窗口）的标识：没有标题的对话靠它区分窗口
   * @param ensure    找到 / 拉起后台的函数（测试时替换）
   */
  constructor(
    private readonly config: Config,
    private readonly clientKey: string,
    private readonly ensure: (config: Config) => Promise<DaemonConnection> = ensureDaemon
  ) {}

  get port(): number | undefined {
    return this.conn?.port;
  }

  private connect(): Promise<DaemonConnection> {
    if (this.conn) return Promise.resolve(this.conn);
    // 同时来了几个调用也只找一次后台
    this.connecting ??= this.ensure(this.config)
      .then((conn) => (this.conn = conn))
      .finally(() => {
        this.connecting = undefined;
      });
    return this.connecting;
  }

  /** 发一个请求；后台连不上 / 令牌失效（它重启过）就重新找一次后台，再试一次 */
  private async call<T>(run: (conn: DaemonConnection) => Promise<CallResult<T>>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const conn = await this.connect();
      try {
        const res = await run(conn);
        if (res.status === 401) throw Object.assign(new Error('后台拒绝了访问令牌'), { code: 'DAEMON_UNAUTHORIZED' });
        if (res.status >= 400 || res.body === undefined) {
          throw new MCPError(`后台服务返回了 ${res.status}`, 'DAEMON_ERROR', res.body);
        }
        return res.body;
      } catch (error) {
        if (attempt === 0 && isConnectionLost(error)) {
          logger.warn(`后台服务连不上（${(error as { code?: string }).code}），重新查找 / 拉起后重试`);
          this.conn = undefined;
          continue;
        }
        throw error;
      }
    }
  }

  createSession(workSummary: string, timeoutSeconds: number, opts: CreateSessionOptions = {}): Promise<FeedbackSessionSnapshot> {
    const body: CreateSessionRequest = {
      workSummary,
      timeoutSeconds,
      title: opts.title,
      conversationId: opts.conversationId,
      chatName: opts.chatName,
      clientKey: this.clientKey
    };
    return this.call((conn) => callDaemon<FeedbackSessionSnapshot>(conn, 'POST', `${INTERNAL_PREFIX}/sessions`, body, { timeoutMs: 30_000 }));
  }

  async waitForFeedback(sessionId: string, waitSeconds: number, signal?: AbortSignal): Promise<FeedbackSessionSnapshot> {
    const body: WaitRequest = { waitSeconds };
    try {
      return await this.call((conn) =>
        callDaemon<FeedbackSessionSnapshot>(conn, 'POST', `${INTERNAL_PREFIX}/sessions/${encodeURIComponent(sessionId)}/wait`, body, {
          signal,
          timeoutMs: waitSeconds * 1000 + WAIT_SLACK_MS
        })
      );
    } catch (error) {
      // Cursor 取消了这次调用：连接已断开，后台会把这次等待记为被取消；这里给个占位结果，调用方不会再用它
      if (error instanceof AbortedError) return { session_id: sessionId, status: 'waiting', feedback: [], remaining_seconds: 0 };
      throw error;
    }
  }

  pollFeedback(sessionId: string): Promise<FeedbackSessionSnapshot> {
    return this.call((conn) =>
      callDaemon<FeedbackSessionSnapshot>(conn, 'POST', `${INTERNAL_PREFIX}/sessions/${encodeURIComponent(sessionId)}/poll`, {}, { timeoutMs: 30_000 })
    );
  }

  async takePendingInstructions(title?: string): Promise<PendingInstruction[]> {
    const body: TakePendingRequest = { title, clientKey: this.clientKey };
    const res = await this.call((conn) => callDaemon<TakePendingResponse>(conn, 'POST', `${INTERNAL_PREFIX}/pending/take`, body, { timeoutMs: 30_000 }));
    return res.items;
  }

  async markReplyDelivered(sessionId: string): Promise<void> {
    try {
      await this.call((conn) =>
        callDaemon<{ ok: boolean }>(conn, 'POST', `${INTERNAL_PREFIX}/sessions/${encodeURIComponent(sessionId)}/delivered`, {}, { timeoutMs: 10_000 })
      );
    } catch (error) {
      logger.warn('标记回复已取走失败（不影响送达）:', error);
    }
  }
}
