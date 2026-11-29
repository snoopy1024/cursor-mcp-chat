/**
 * 探测端口上是不是本应用的实例 / 后台服务
 */

import http from 'http';
import net from 'net';
import { probeInstance } from '../daemon/probe.js';
import { APP_NAME } from '../types/index.js';

describe('probeInstance', () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (closers.length) await closers.pop()!();
  });

  const listenHttp = (handler: http.RequestListener): Promise<number> =>
    new Promise((resolve) => {
      const server = http.createServer(handler);
      server.listen(0, '127.0.0.1', () => {
        closers.push(() => new Promise((r) => { server.close(() => r()); (server as any).closeAllConnections?.(); }));
        resolve((server.address() as net.AddressInfo).port);
      });
    });

  test('app = 本应用才算：后台服务带 role / protocol / buildId / pid', async () => {
    const port = await listenHttp((_req, res) =>
      res.end(JSON.stringify({ app: APP_NAME, version: '2.2.0', role: 'daemon', protocol: 1, buildId: '2.2.0+1', pid: 99 })));
    expect(await probeInstance(port)).toEqual({ app: APP_NAME, version: '2.2.0', role: 'daemon', protocol: 1, buildId: '2.2.0+1', pid: 99 });
  });

  test('嵌在 MCP 进程里的老实例：认得出是本应用，但没有 role', async () => {
    const port = await listenHttp((_req, res) => res.end(JSON.stringify({ app: APP_NAME, version: '2.2.0' })));
    const info = await probeInstance(port);
    expect(info?.app).toBe(APP_NAME);
    expect(info?.role).toBeUndefined();
  });

  test('升级前旧版的回答（只有 version + timestamp）也认作本应用', async () => {
    const port = await listenHttp((_req, res) => res.end(JSON.stringify({ version: '2.2.0', timestamp: '2026-11-27T00:00:00Z' })));
    expect((await probeInstance(port))?.role).toBeUndefined();
    expect(await probeInstance(port)).toBeDefined();
  });

  test('别的程序 / 不是 JSON / 字段对不上：都当作没有', async () => {
    const other = await listenHttp((_req, res) => res.end(JSON.stringify({ app: 'something-else' })));
    const html = await listenHttp((_req, res) => res.end('<html>hi</html>'));
    const unrelated = await listenHttp((_req, res) => res.end(JSON.stringify({ version: 3 })));
    expect(await probeInstance(other)).toBeUndefined();
    expect(await probeInstance(html)).toBeUndefined();
    expect(await probeInstance(unrelated)).toBeUndefined();
  });

  test('没人监听 / 连上就断开 / 一直不回话：都当作没有', async () => {
    const closed = await listenHttp((_req, res) => res.end('{}'));
    await closers.pop()!();
    expect(await probeInstance(closed)).toBeUndefined();

    const rude = await new Promise<number>((resolve) => {
      const server = net.createServer((sock) => sock.destroy());
      server.listen(0, '127.0.0.1', () => {
        closers.push(() => new Promise((r) => server.close(() => r())));
        resolve((server.address() as net.AddressInfo).port);
      });
    });
    expect(await probeInstance(rude)).toBeUndefined();

    const silent = await listenHttp(() => undefined);
    expect(await probeInstance(silent, 200)).toBeUndefined();
  });
});
