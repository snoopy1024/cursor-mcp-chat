/**
 * 后台内部接口 + MCP 进程一侧的客户端：真的起一个网页服务，经本机 HTTP 走完整条转发链路
 */

import { jest } from '@jest/globals';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { DaemonBackend } from '../daemon/daemon-backend.js';
import { callDaemon } from '../daemon/http-client.js';
import { registerInternalRoutes } from '../daemon/internal-routes.js';
import { DAEMON_PROTOCOL, INTERNAL_PREFIX, TOKEN_HEADER, type DaemonStatus } from '../daemon/protocol.js';
import { Liveness } from '../server/hub/liveness.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { WebServer } from '../server/web-server.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';

const TOKEN = 'test-token';
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean, timeoutMs = 3000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await wait(20);
  }
  return check();
};

describe('后台内部接口', () => {
  let web: WebServer;
  let port: number;
  let shutdownCalls: number;

  const backend = (clientKey = 'client-a') =>
    new DaemonBackend({ ...createDefaultConfig(), webPort: port }, clientKey, async () => ({ port, token: TOKEN }));

  /** 模拟用户在聊天页点了「发送」 */
  const userReplies = (sessionId: string, text: string, threadId?: string) =>
    (web as any).handleFeedbackSubmission({ emit: jest.fn() }, { text, images: [], timestamp: Date.now(), sessionId, ...(threadId ? { threadId } : {}) });

  beforeEach(async () => {
    process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-daemon-test-'));
    shutdownCalls = 0;
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    web = new WebServer(config);
    (web as any).openFeedbackPage = async () => undefined;
    web.mountRoutes((app) =>
      registerInternalRoutes(app, web, {
        token: TOKEN,
        status: (): DaemonStatus => ({
          pid: process.pid, port, protocol: DAEMON_PROTOCOL, version: 'test', buildId: 'test',
          startedAt: Date.now(), uptimeSeconds: 0, ...web.getActivity()
        }),
        shutdown: () => { shutdownCalls++; }
      })
    );
    await web.start();
    port = web.getPort();
  });

  afterEach(async () => {
    await web.stop();
  });

  describe('访问令牌', () => {
    test('没带令牌 / 令牌不对：401，什么都不会发生', async () => {
      for (const token of ['', 'wrong', TOKEN + 'x']) {
        const res = await callDaemon({ port, token }, 'POST', `${INTERNAL_PREFIX}/sessions`, { workSummary: 'x', timeoutSeconds: 60 });
        expect(res.status).toBe(401);
      }
      expect(ThreadStore.list()).toHaveLength(0);
    });

    test('令牌放在请求头里才算', async () => {
      const res = await fetch(`http://127.0.0.1:${port}${INTERNAL_PREFIX}/status`, { headers: { [TOKEN_HEADER]: TOKEN } });
      expect(res.status).toBe(200);
      expect(((await res.json()) as DaemonStatus).protocol).toBe(DAEMON_PROTOCOL);
      expect((await fetch(`http://127.0.0.1:${port}${INTERNAL_PREFIX}/status`)).status).toBe(401);
    });
  });

  describe('走完一次完整的汇报 → 等待 → 回复', () => {
    test('创建会话 → wait 挂着 → 用户回复 → wait 拿到回复 → 标记已取走', async () => {
      const be = backend();
      const snapshot = await be.createSession('转发测试汇报', 300, { title: '转发项目' });
      expect(snapshot.status).toBe('waiting');
      expect(snapshot.feedback_url).toBe(`http://localhost:${port}`);

      const waiting = be.waitForFeedback(snapshot.session_id, 10);
      await wait(50);
      const thread = ThreadStore.findByTitle('转发项目')!;
      expect(web.getActivity().waitingSessions).toBe(1);

      await userReplies(snapshot.session_id, '收到，继续', thread.id);
      const result = await waiting;
      expect(result.status).toBe('completed');
      expect(result.feedback[0]?.text).toBe('收到，继续');

      await be.markReplyDelivered(snapshot.session_id);
      const reply = ThreadStore.messages(thread.id).find((m) => m.role === 'user' && m.kind === 'reply');
      expect(reply?.delivered).toBe(true);
    });

    test('poll：返回当前状态；不存在的会话是 not_found（后台重启过 / 已过期）', async () => {
      const be = backend();
      const snapshot = await be.createSession('poll 测试', 300, { title: 'poll' });
      expect((await be.pollFeedback(snapshot.session_id)).status).toBe('waiting');
      const missing = await be.pollFeedback('feedback_0_nope');
      expect(missing.status).toBe('not_found');
    });

    test('check_pending_instructions：按标题只取这个对话的排队指令', async () => {
      const be = backend();
      const a = ThreadStore.create({ title: 'A', titleSource: 'ai', aiTitle: 'A' });
      const b = ThreadStore.create({ title: 'B', titleSource: 'ai', aiTitle: 'B' });
      PendingInstructionStore.add('给 A', { threadId: a.id });
      PendingInstructionStore.add('给 B', { threadId: b.id });

      const taken = await be.takePendingInstructions('A');
      expect(taken.map((t) => t.content)).toEqual(['给 A']);
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B']);
    });
  });

  describe('Cursor 里点了停止（取消等待）', () => {
    test('MCP 进程这边取消请求：后台把这次等待记为被取消', async () => {
      const be = backend();
      const snapshot = await be.createSession('取消测试', 300, { title: '取消' });
      const thread = ThreadStore.findByTitle('取消')!;

      const controller = new AbortController();
      const waiting = be.waitForFeedback(snapshot.session_id, 30, controller.signal);
      await until(() => Liveness.read(thread.id)?.state === 'waiting');
      controller.abort();

      // 调用方拿到占位结果，不会抛错
      expect((await waiting).status).toBe('waiting');
      // 后台那边：连接断开 → 等待收口 → 心跳记为 aborted
      expect(await until(() => Liveness.read(thread.id)?.state === 'aborted')).toBe(true);
    });
  });

  describe('多个 Cursor 窗口共用一个后台', () => {
    test('两个窗口都不带标题汇报：各自一个对话，不会混在一起', async () => {
      const a = await backend('window-a').createSession('窗口 A 的汇报', 300);
      const b = await backend('window-b').createSession('窗口 B 的汇报', 300);
      expect(a.session_id).not.toBe(b.session_id);
      const threads = ThreadStore.list();
      expect(threads).toHaveLength(2);
      expect(new Set(threads.map((t) => t.processKey)).size).toBe(2);
    });

    test('续等（work_summary 为 "."）且没带标题：回到这个窗口自己的对话，不会跑到别的窗口的对话里', async () => {
      const winA = backend('window-a');
      const winB = backend('window-b');
      await winA.createSession('A 的汇报', 300);
      await winB.createSession('B 的汇报', 300);
      const before = ThreadStore.list().length;

      await winA.createSession('.', 300);
      await winB.createSession('.', 300);

      expect(ThreadStore.list()).toHaveLength(before); // 没有多出新对话
      for (const t of ThreadStore.list()) {
        // 每个对话只有它自己窗口的那条汇报
        expect(ThreadStore.messages(t.id).filter((m) => m.kind === 'report')).toHaveLength(1);
      }
    });

    test('不带标题取排队指令：只取自己窗口汇报过的对话的，别的窗口的留着', async () => {
      const winA = backend('window-a');
      const winB = backend('window-b');
      await winA.createSession('A 的汇报', 300);
      await winB.createSession('B 的汇报', 300);
      const [threadA, threadB] = [
        ThreadStore.list().find((t) => t.processKey === 'window-a')!,
        ThreadStore.list().find((t) => t.processKey === 'window-b')!
      ];
      PendingInstructionStore.add('给 A', { threadId: threadA.id });
      PendingInstructionStore.add('给 B', { threadId: threadB.id });

      expect((await winA.takePendingInstructions()).map((t) => t.content)).toEqual(['给 A']);
      expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B']);
      expect((await winB.takePendingInstructions()).map((t) => t.content)).toEqual(['给 B']);
    });
  });

  describe('关闭后台', () => {
    const shutdown = (force?: boolean) =>
      callDaemon<{ ok: boolean; reason?: string; waitingSessions?: number }>({ port, token: TOKEN }, 'POST', `${INTERNAL_PREFIX}/shutdown`, force ? { force: true } : {});

    test('有对话在等回复时拒绝关闭（409），force 才关', async () => {
      await backend().createSession('还在等', 300, { title: 'busy' });

      const refused = await shutdown();
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ ok: false, reason: 'busy', waitingSessions: 1 });
      await wait(200);
      expect(shutdownCalls).toBe(0);

      expect((await shutdown(true)).body?.ok).toBe(true);
      expect(await until(() => shutdownCalls === 1)).toBe(true);
    });

    test('没人在等：直接允许关闭', async () => {
      expect((await shutdown()).body?.ok).toBe(true);
      expect(await until(() => shutdownCalls === 1)).toBe(true);
    });
  });

  describe('后台中途没了 / 重启了：客户端重新找一次后台再试', () => {
    test('第一次连到的是已经没人监听的旧端口：重新 ensure 一次，请求照样成功', async () => {
      const deadPort = await new Promise<number>((resolve) => {
        const s = net.createServer();
        s.listen(0, '127.0.0.1', () => {
          const p = (s.address() as net.AddressInfo).port;
          s.close(() => resolve(p));
        });
      });
      const ensure = jest.fn<() => Promise<{ port: number; token: string }>>()
        .mockResolvedValueOnce({ port: deadPort, token: TOKEN })
        .mockResolvedValue({ port, token: TOKEN });
      const be = new DaemonBackend({ ...createDefaultConfig(), webPort: port }, 'client-x', ensure);

      const snapshot = await be.createSession('重试测试', 300, { title: 'retry' });
      expect(snapshot.status).toBe('waiting');
      expect(ensure).toHaveBeenCalledTimes(2);
      expect(be.port).toBe(port);
    });

    test('令牌过期（后台重启换了令牌）：重新读取令牌后重试', async () => {
      const ensure = jest.fn<() => Promise<{ port: number; token: string }>>()
        .mockResolvedValueOnce({ port, token: 'old-token' })
        .mockResolvedValue({ port, token: TOKEN });
      const be = new DaemonBackend({ ...createDefaultConfig(), webPort: port }, 'client-x', ensure);

      expect((await be.createSession('令牌测试', 300, { title: 'tok' })).status).toBe('waiting');
      expect(ensure).toHaveBeenCalledTimes(2);
    });

    test('重试一次还不行就把错误抛出来，不无限重试', async () => {
      const ensure = jest.fn<() => Promise<{ port: number; token: string }>>().mockResolvedValue({ port, token: 'always-wrong' });
      const be = new DaemonBackend({ ...createDefaultConfig(), webPort: port }, 'client-x', ensure);
      await expect(be.createSession('x', 300)).rejects.toMatchObject({ code: 'DAEMON_UNAUTHORIZED' });
      expect(ensure).toHaveBeenCalledTimes(2);
    });
  });
});
