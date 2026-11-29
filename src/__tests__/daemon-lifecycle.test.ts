/**
 * 后台的空闲退出规则、登记文件、端口严格占用、stdin 关闭检测
 */

import { jest } from '@jest/globals';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { createDefaultConfig } from '../config/index.js';
import { daemonFilePath, readDaemonFile, removeDaemonFile, rotateDaemonLog, writeDaemonFile, type DaemonFile } from '../daemon/daemon-file.js';
import { defaultIdleExitMs, shouldExitIdle } from '../daemon/run-daemon.js';
import { MCPError } from '../types/index.js';
import { WebServer } from '../server/web-server.js';
import { onStdinClosed } from '../utils/stdin-watch.js';

const file = (over: Partial<DaemonFile> = {}): DaemonFile => ({
  pid: 1234, port: 18053, token: 'secret', protocol: 1, version: '2.2.0', buildId: 'b', startedAt: 1, ...over
});

beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-lifecycle-test-'));
});

describe('空闲退出', () => {
  const base = { idleExitMs: 600_000, now: 1_000_000, lastRequestAt: 0, waitingSessions: 0, pageClients: 0 };

  test('什么都没有、足够久没人用：退出', () => {
    expect(shouldExitIdle(base)).toBe(true);
  });

  test('没到空闲时间：不退出', () => {
    expect(shouldExitIdle({ ...base, lastRequestAt: base.now - 599_000 })).toBe(false);
  });

  test('有对话在等回复：永远不退出', () => {
    expect(shouldExitIdle({ ...base, waitingSessions: 1 })).toBe(false);
  });

  test('聊天页还开着：不退出', () => {
    expect(shouldExitIdle({ ...base, pageClients: 1 })).toBe(false);
  });

  test('空闲时间设为 0 = 常驻', () => {
    expect(shouldExitIdle({ ...base, idleExitMs: 0 })).toBe(false);
  });

  test('MCP_DAEMON_IDLE_MINUTES：默认 10 分钟，0 = 常驻，乱填回退默认', () => {
    expect(defaultIdleExitMs({})).toBe(600_000);
    expect(defaultIdleExitMs({ MCP_DAEMON_IDLE_MINUTES: '30' })).toBe(1_800_000);
    expect(defaultIdleExitMs({ MCP_DAEMON_IDLE_MINUTES: '0' })).toBe(0);
    expect(defaultIdleExitMs({ MCP_DAEMON_IDLE_MINUTES: 'abc' })).toBe(600_000);
    expect(defaultIdleExitMs({ MCP_DAEMON_IDLE_MINUTES: '-5' })).toBe(600_000);
  });
});

describe('登记文件 daemon.json', () => {
  test('写入后能读回；文件只有自己能读（令牌在里面）', () => {
    writeDaemonFile(file());
    expect(readDaemonFile()).toEqual(file());
    if (process.platform !== 'win32') {
      expect(fs.statSync(daemonFilePath()).mode & 0o777).toBe(0o600);
    }
  });

  test('没有文件 / 内容坏了 / 缺字段：都当作没有', () => {
    expect(readDaemonFile()).toBeUndefined();
    fs.mkdirSync(path.dirname(daemonFilePath()), { recursive: true });
    fs.writeFileSync(daemonFilePath(), '{坏了');
    expect(readDaemonFile()).toBeUndefined();
    fs.writeFileSync(daemonFilePath(), JSON.stringify({ pid: 1, port: 2 }));
    expect(readDaemonFile()).toBeUndefined();
  });

  test('退出时只删自己写的那份：别的后台刚接手的登记不能被误删', () => {
    writeDaemonFile(file({ pid: 222 }));
    removeDaemonFile(111);
    expect(readDaemonFile()?.pid).toBe(222);
    removeDaemonFile(222);
    expect(readDaemonFile()).toBeUndefined();
  });

  test('日志超过上限换成 .old，只留一份', () => {
    const log = path.join(process.env['MCP_FEEDBACK_DATA_DIR']!, 'daemon.log');
    fs.writeFileSync(log, 'x'.repeat(200));
    rotateDaemonLog(100);
    expect(fs.existsSync(log)).toBe(false);
    expect(fs.readFileSync(`${log}.old`, 'utf8')).toHaveLength(200);
    fs.writeFileSync(log, 'small');
    rotateDaemonLog(100);
    expect(fs.existsSync(log)).toBe(true);
  });
});

describe('聊天页端口是固定的', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()!();
  });

  test('端口被占用：启动失败并报 PORT_OCCUPIED，不会换到别的端口', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise((r) => blocker.close(() => r())));
    const taken = (blocker.address() as net.AddressInfo).port;

    const config = createDefaultConfig();
    config.webPort = taken;
    config.logLevel = 'error';
    const web = new WebServer(config);
    // 没启动成功的实例不会被 stop() 清理，构造时建的清理定时器要自己收，免得测试进程退不出去
    closers.push(async () => (web as any).sessionStorage.stopCleanupTimer());

    const error = await web.start().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MCPError);
    expect((error as MCPError).code).toBe('PORT_OCCUPIED');
    expect(web.isRunning()).toBe(false);
  });

  test('端口空着：就用配置里的这个端口', async () => {
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const free = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const config = createDefaultConfig();
    config.webPort = free;
    config.logLevel = 'error';
    const web = new WebServer(config);
    closers.push(() => web.stop());
    await web.start();
    expect(web.getPort()).toBe(free);
  });
});

describe('stdin 关闭检测（别留下没人要的残留进程）', () => {
  test('管道结束 / 关闭时回调一次，且只一次', () => {
    const stream = new PassThrough();
    const cb = jest.fn();
    onStdinClosed(stream, cb);
    stream.end();
    stream.resume();
    stream.destroy();
    return new Promise<void>((resolve) => setImmediate(() => {
      expect(cb).toHaveBeenCalledTimes(1);
      resolve();
    }));
  });

  test('管道还开着时不回调', () => {
    const stream = new PassThrough();
    const cb = jest.fn();
    onStdinClosed(stream, cb);
    stream.write('data');
    expect(cb).not.toHaveBeenCalled();
    stream.destroy();
  });
});
