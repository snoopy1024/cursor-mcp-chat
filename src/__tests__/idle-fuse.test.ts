import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { WebServer } from '../server/web-server.js';
import { waitUntil } from '../utils/wait-until.js';

// 对话线程会落盘：测试用临时目录，别污染真实数据
process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-fuse-test-'));

const FUSE_MS: number = (WebServer as any).FUSE_IDLE_MS;
const HOUR_AND_MORE = FUSE_MS + 10 * 60 * 1000;

describe('无人操作熔断（从汇报弹出页面起计时）', () => {
  let webServer: WebServer;

  // 内部状态/方法：直接操作，避免真的等一小时
  const internals = () => webServer as any;

  const timeoutText = (sessionId: string): string => {
    const snapshot = webServer.pollFeedback(sessionId);
    expect(snapshot.status).toBe('timed_out');
    return snapshot.feedback[0]?.text ?? '';
  };

  beforeEach(async () => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    internals().openFeedbackPage = async () => undefined; // 测试不开真实浏览器
    await webServer.start();
  });

  afterEach(async () => {
    await webServer.stop();
  });

  test('Cursor 先干了 1 小时再汇报：新汇报重置起点，到点只待机，不会一弹出就熔断', async () => {
    internals().lastHumanActivityAt = Date.now() - HOUR_AND_MORE;

    const { session_id } = await webServer.createFeedbackSession('跑了很久之后的汇报', 300);
    internals().handleSessionTimeout(session_id);

    expect(timeoutText(session_id)).toContain('[待机]');
  });

  test('续等占位符（"."）不重置起点：无人操作满线后熔断', async () => {
    internals().lastHumanActivityAt = Date.now() - HOUR_AND_MORE;

    const { session_id } = await webServer.createFeedbackSession('.', 300);
    internals().handleSessionTimeout(session_id);

    expect(timeoutText(session_id)).toContain('任务结束');
  });

  test('页面一直开着也会按时熔断，不用等到续期上限', async () => {
    const { session_id } = await webServer.createFeedbackSession('汇报', 300);
    internals().io.sockets.sockets.set('fake-page', {}); // 假装有页面在线
    // 熔断按对话各自计时：这个对话自汇报弹出后一小时多都没人响应
    const threadId = internals().sessionStorage.getSession(session_id).threadId as string;
    internals().threadActivityAt.set(threadId, Date.now() - HOUR_AND_MORE);
    internals().lastHumanActivityAt = Date.now() - HOUR_AND_MORE;

    internals().handleSessionTimeout(session_id);

    expect(timeoutText(session_id)).toContain('任务结束');
    internals().io.sockets.sockets.delete('fake-page');
  });

  test('页面在线且没到熔断线：静默续期，会话保持等待', async () => {
    const { session_id } = await webServer.createFeedbackSession('汇报', 300);
    internals().io.sockets.sockets.set('fake-page', {});

    internals().handleSessionTimeout(session_id);

    expect(webServer.pollFeedback(session_id).status).toBe('waiting');
    expect(internals().sessionTimers.has(session_id)).toBe(true);
    internals().io.sockets.sockets.delete('fake-page');
  });

  test('续期定时器不会跨过熔断线：距熔断只剩 5 秒时，下次检查就在 5 秒内', async () => {
    internals().lastHumanActivityAt = Date.now() - (FUSE_MS - 5000);

    expect(internals().nextTimerMs(300 * 1000)).toBeLessThanOrEqual(5000);
    expect(internals().nextTimerMs(300 * 1000)).toBeGreaterThanOrEqual(1000);

    internals().lastHumanActivityAt = Date.now();
    expect(internals().nextTimerMs(300 * 1000)).toBe(300 * 1000);
  });

  test('页面上报 user_activity（还开着的老标签页在发）不会重置熔断起点：倒计时只认新汇报', async () => {
    const WS = (globalThis as any).WebSocket;
    if (!WS) {
      console.warn('当前 Node 没有全局 WebSocket，跳过');
      return;
    }
    const snapshot = await webServer.createFeedbackSession('汇报', 300);
    const port = new URL(snapshot.feedback_url as string).port;
    const threadId = internals().sessionStorage.getSession(snapshot.session_id).threadId as string;
    internals().lastHumanActivityAt = Date.now() - HOUR_AND_MORE;
    internals().threadActivityAt.set(threadId, 1); // 对话的起点放到很久以前

    const ws = new WS(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    let sent = false;
    ws.onmessage = (event: { data: string }) => {
      const data = String(event.data);
      if (data.startsWith('0')) ws.send('40'); // engine.io 握手后加入默认命名空间
      else if (data.startsWith('40')) {
        // 命名空间连上后上报活动（带对话 ID 的、不带的各一条）
        ws.send(`42["user_activity",{"threadId":"${threadId}"}]`);
        ws.send('42["user_activity"]');
        sent = true;
      } else if (data === '2') ws.send('3'); // 回应心跳 ping
    };

    await waitUntil(() => sent, 3000, 50);
    await new Promise((resolve) => setTimeout(resolve, 300)); // 给服务端一点时间处理（如果它错误地处理了的话）
    ws.close();

    expect(internals().threadActivityAt.get(threadId)).toBe(1);
    expect(Date.now() - internals().lastHumanActivityAt).toBeGreaterThan(FUSE_MS);
  });
});
