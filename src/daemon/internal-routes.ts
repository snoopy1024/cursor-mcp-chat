/**
 * 后台服务对 MCP 进程开放的内部接口（/internal/*）。
 *
 * 每个 Cursor 窗口的 MCP 进程不再自己开网页服务，而是把工具调用转发到这里。
 * 所有请求都要带令牌（TOKEN_HEADER）：默认只监听本机，但用户把服务开放到局域网时，这是最后一道门。
 */

import { timingSafeEqual } from 'crypto';
import express from 'express';
import { MAX_WAIT_SECONDS } from '../server/wait-limits.js';
import { logger } from '../utils/logger.js';
import {
  INTERNAL_PREFIX,
  TOKEN_HEADER,
  type CreateSessionRequest,
  type DaemonStatus,
  type InternalApiHost,
  type ShutdownRequest,
  type ShutdownResponse,
  type TakePendingRequest,
  type TakePendingResponse,
  type WaitRequest
} from './protocol.js';

export interface InternalApiOptions {
  /** 内部接口的访问令牌 */
  token: string;
  /** 现在的运行状态（GET /internal/status） */
  status: () => DaemonStatus;
  /** 请求关闭后台（POST /internal/shutdown 通过检查后调用；调用方负责真的退出） */
  shutdown: () => void;
  /** 每收到一个通过鉴权的请求就调用一次：后台据此判断「最近有没有人在用」 */
  onRequest?: () => void;
}

const asString = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerInternalRoutes(app: express.Application, host: InternalApiHost, options: InternalApiOptions): void {
  const router = express.Router();

  router.use((req, res, next) => {
    if (!tokenMatches(req.headers[TOKEN_HEADER], options.token)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    options.onRequest?.();
    next();
  });

  /** 路由里的异常统一变成 500，不让一次出错把长轮询的连接悬在那里 */
  const guarded =
    (handler: (req: express.Request, res: express.Response) => Promise<void> | void): express.RequestHandler =>
    (req, res) => {
      Promise.resolve()
        .then(() => handler(req, res))
        .catch((error: unknown) => {
          logger.error(`内部接口出错 ${req.method} ${req.path}:`, error);
          if (!res.headersSent) res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
        });
    };

  router.get('/status', guarded((_req, res) => {
    res.json(options.status());
  }));

  router.post('/sessions', guarded(async (req, res) => {
    const body = (req.body ?? {}) as Partial<CreateSessionRequest>;
    if (typeof body.workSummary !== 'string' || typeof body.timeoutSeconds !== 'number') {
      res.status(400).json({ error: 'workSummary / timeoutSeconds 缺失或类型不对' });
      return;
    }
    const title = asString(body.title);
    const conversationId = asString(body.conversationId);
    const chatName = asString(body.chatName);
    const clientKey = asString(body.clientKey);
    const snapshot = await host.createFeedbackSession(body.workSummary, body.timeoutSeconds, {
      ...(title ? { title } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...(chatName ? { chatName } : {}),
      ...(clientKey ? { clientKey } : {})
    });
    res.json(snapshot);
  }));

  // 长轮询：一直挂到用户回复 / 超时 / MCP 进程那边断开
  router.post('/sessions/:id/wait', guarded(async (req, res) => {
    const body = (req.body ?? {}) as Partial<WaitRequest>;
    const waitSeconds = typeof body.waitSeconds === 'number' ? body.waitSeconds : MAX_WAIT_SECONDS;
    // MCP 进程断了（Cursor 里点了停止 / 窗口关了）：把这次等待标记为被取消，页面稍后就知道没人在等了
    const aborter = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) aborter.abort();
    });
    const snapshot = await host.waitForFeedback(req.params['id'] ?? '', waitSeconds, aborter.signal);
    if (!aborter.signal.aborted && !res.writableEnded) res.json(snapshot);
  }));

  router.post('/sessions/:id/poll', guarded((req, res) => {
    const id = req.params['id'] ?? '';
    host.touchSessionAlive(id);
    res.json(host.pollFeedback(id));
  }));

  router.post('/sessions/:id/delivered', guarded((req, res) => {
    host.markReplyDelivered(req.params['id'] ?? '');
    res.json({ ok: true });
  }));

  router.post('/pending/take', guarded((req, res) => {
    const body = (req.body ?? {}) as Partial<TakePendingRequest>;
    const response: TakePendingResponse = { items: host.takePendingInstructions(asString(body.title), asString(body.clientKey)) };
    res.json(response);
  }));

  router.post('/shutdown', guarded((req, res) => {
    const body = (req.body ?? {}) as Partial<ShutdownRequest>;
    const { waitingSessions } = host.getActivity();
    if (!body.force && waitingSessions > 0) {
      const refused: ShutdownResponse = { ok: false, reason: 'busy', waitingSessions };
      res.status(409).json(refused);
      return;
    }
    const accepted: ShutdownResponse = { ok: true };
    res.json(accepted);
    // 等响应发出去再动手
    setTimeout(options.shutdown, 100);
  }));

  app.use(INTERNAL_PREFIX, router);
}
