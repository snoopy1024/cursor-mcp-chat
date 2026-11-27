import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { ActivityWriter, loadActivity } from '../server/hub/activity-store.js';
import { WebServer } from '../server/web-server.js';

// 熔断起点会落盘：每个用例用独立临时目录
beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-activity-test-'));
});

const dataFile = (): string => path.join(process.env['MCP_FEEDBACK_DATA_DIR']!, 'thread-activity.json');

describe('熔断起点落盘（activity-store）', () => {
  test('写下去再读回来，内容一致', () => {
    const threads = new Map([['t1', 1000], ['t2', 2000]]);
    new ActivityWriter(() => ({ global: 500, threads })).flush();

    const loaded = loadActivity(() => true);
    expect(loaded.global).toBe(500);
    expect([...loaded.threads]).toEqual([['t1', 1000], ['t2', 2000]]);
  });

  test('已经被删掉的对话读回来时丢弃', () => {
    new ActivityWriter(() => ({ global: 1, threads: new Map([['alive', 10], ['gone', 20]]) })).flush();

    const loaded = loadActivity((id) => id === 'alive');
    expect([...loaded.threads.keys()]).toEqual(['alive']);
  });

  test('没有文件 / 文件损坏 / 数值不合法：当作没有记录，不抛错', () => {
    expect(loadActivity(() => true)).toEqual({ global: undefined, threads: new Map() });

    fs.writeFileSync(dataFile(), '{坏的', 'utf8');
    expect(loadActivity(() => true).global).toBeUndefined();

    fs.writeFileSync(dataFile(), JSON.stringify({ global: 'x', threads: { a: -5, b: 'y', c: 30 } }), 'utf8');
    const loaded = loadActivity(() => true);
    expect(loaded.global).toBeUndefined();
    expect([...loaded.threads]).toEqual([['c', 30]]);
  });

  test('schedule 是防抖的：多次标记只在稍后落一次盘，flush 立刻落盘', () => {
    const writer = new ActivityWriter(() => ({ global: 7, threads: new Map() }));
    writer.schedule();
    writer.schedule();
    expect(fs.existsSync(dataFile())).toBe(false); // 还没到点

    writer.flush();
    expect(JSON.parse(fs.readFileSync(dataFile(), 'utf8')).global).toBe(7);
  });
});

describe('WebServer：重启不会把倒计时拉回 60:00', () => {
  const FUSE_MS: number = (WebServer as any).FUSE_IDLE_MS;

  const boot = async (): Promise<WebServer> => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    const server = new WebServer(config);
    (server as any).openFeedbackPage = async () => undefined;
    await server.start();
    return server;
  };

  test('30 分钟前汇报的对话，进程重启后倒计时还是只剩 30 分钟', async () => {
    const first = await boot();
    const { session_id } = await first.createFeedbackSession('汇报', 300, { title: '重启对话' });
    const threadId = (first as any).sessionStorage.getSession(session_id).threadId as string;
    (first as any).threadActivityAt.set(threadId, Date.now() - 30 * 60 * 1000); // 假装是 30 分钟前
    // 全局起点就是「第一次启动的时刻」，真实环境里早就是很久以前了；这里手动放到很久以前，单看这个对话自己的计时
    (first as any).lastHumanActivityAt = Date.now() - 2 * FUSE_MS;
    await first.stop(); // 停止时落盘

    const second = await boot();
    try {
      const left = (second as any).deadlineOf(threadId) - Date.now();
      expect(left).toBeLessThan(FUSE_MS - 29 * 60 * 1000);
      expect(left).toBeGreaterThan(FUSE_MS - 31 * 60 * 1000);
    } finally {
      await second.stop();
    }
  });

  test('全局起点也沿用：重启不会把「服务启动时刻」当成新的操作', async () => {
    const first = await boot();
    (first as any).lastHumanActivityAt = Date.now() - 2 * FUSE_MS;
    await first.stop();

    const second = await boot();
    try {
      expect(Date.now() - (second as any).lastHumanActivityAt).toBeGreaterThan(FUSE_MS);
    } finally {
      await second.stop();
    }
  });
});
