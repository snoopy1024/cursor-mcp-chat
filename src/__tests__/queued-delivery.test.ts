import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { WebServer } from '../server/web-server.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';

// 排队指令会落盘：测试用临时目录，别污染真实数据
process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-queue-test-'));

describe('排队指令的送达', () => {
  let webServer: WebServer;

  beforeEach(async () => {
    PendingInstructionStore.clearPending();
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    (webServer as any).openFeedbackPage = async () => undefined; // 测试不开真实浏览器
    await webServer.start();
  });

  afterEach(async () => {
    await webServer.stop();
  });

  test('用户排队发生在 AI「检查指令」和「发真汇报」之间：真汇报也要立即带走，不能卡在排队中', async () => {
    PendingInstructionStore.add('去掉对话收起的功能');

    const snapshot = await webServer.createFeedbackSession('这是一份真汇报', 300);

    expect(snapshot.status).toBe('completed');
    expect(snapshot.feedback[0]?.text).toContain('去掉对话收起的功能');
    expect(PendingInstructionStore.list()).toHaveLength(0);
    expect(PendingInstructionStore.history()).toHaveLength(1);
  });

  test('续等（"."）仍然会带走排队指令', async () => {
    PendingInstructionStore.add('先做这个');

    const snapshot = await webServer.createFeedbackSession('.', 300);

    expect(snapshot.status).toBe('completed');
    expect(snapshot.feedback[0]?.text).toContain('先做这个');
    expect(PendingInstructionStore.list()).toHaveLength(0);
  });

  test('多条排队指令按先后顺序一起送达', async () => {
    PendingInstructionStore.add('第一件');
    PendingInstructionStore.add('第二件');

    const snapshot = await webServer.createFeedbackSession('汇报', 300);
    const text = snapshot.feedback[0]?.text ?? '';

    expect(text).toContain('[#1] 第一件');
    expect(text).toContain('[#2] 第二件');
    expect(text.indexOf('第一件')).toBeLessThan(text.indexOf('第二件'));
  });

  test('没有排队指令时，真汇报照常等待用户回复', async () => {
    const snapshot = await webServer.createFeedbackSession('汇报', 300);

    expect(snapshot.status).toBe('waiting');
    expect(snapshot.feedback).toHaveLength(0);
  });
});
