/**
 * 只许本机访问：默认只监听 127.0.0.1，并校验 Host / Origin（挡 DNS 重绑定和别的网站的脚本）
 */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import net from 'net';
import express from 'express';
import { createDefaultConfig } from '../config/index.js';
import {
  createLocalGuard,
  isLocalHostHeader,
  isLocalOrigin,
  isLoopbackBindHost,
  isLoopbackHostname,
  resolveBindHost,
} from '../server/local-guard.js';
import { WebServer } from '../server/web-server.js';

process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-guard-test-'));

/** fetch 不让改 Host 头，这里用 http.request */
function request(
  port: number,
  pathname: string,
  headers: Record<string, string> = {},
  method = 'GET'
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('主机名 / 来源判断', () => {
  test.each(['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]'])('%s 是本机', (h) =>
    expect(isLoopbackHostname(h)).toBe(true)
  );
  test.each(['evil.example', '192.168.1.8', '10.0.0.2', '0.0.0.0', 'localhost.evil.com', '127.0.0.1.evil.com', ''])('%s 不是本机', (h) =>
    expect(isLoopbackHostname(h)).toBe(false)
  );

  test('Host 头：带端口 / IPv6 都能认', () => {
    expect(isLocalHostHeader('localhost:18053')).toBe(true);
    expect(isLocalHostHeader('127.0.0.1:18053')).toBe(true);
    expect(isLocalHostHeader('[::1]:18053')).toBe(true);
    expect(isLocalHostHeader('evil.example:18053')).toBe(false);
    expect(isLocalHostHeader('localhost.evil.com')).toBe(false);
    expect(isLocalHostHeader('')).toBe(false);
    expect(isLocalHostHeader(undefined)).toBe(false);
    expect(isLocalHostHeader('a b')).toBe(false);
  });

  test('Origin 头：只认本机上的 http(s) 页面', () => {
    expect(isLocalOrigin('http://localhost:18053')).toBe(true);
    expect(isLocalOrigin('https://127.0.0.1:3000')).toBe(true);
    expect(isLocalOrigin('http://[::1]:18053')).toBe(true);
    expect(isLocalOrigin('https://evil.example')).toBe(false);
    expect(isLocalOrigin('null')).toBe(false);
    expect(isLocalOrigin('file:///etc/passwd')).toBe(false);
    expect(isLocalOrigin(undefined)).toBe(false);
  });

  test('监听地址：没配置 = 只听本机；配了非本机地址 = 对外开放', () => {
    expect(resolveBindHost({})).toBe('127.0.0.1');
    expect(resolveBindHost({ serverHost: '0.0.0.0' })).toBe('0.0.0.0');
    expect(isLoopbackBindHost(undefined)).toBe(true);
    expect(isLoopbackBindHost('127.0.0.1')).toBe(true);
    expect(isLoopbackBindHost('localhost')).toBe(true);
    expect(isLoopbackBindHost('0.0.0.0')).toBe(false);
    expect(isLoopbackBindHost('192.168.1.8')).toBe(false);
  });
});

describe('createLocalGuard', () => {
  test('默认开启；明确对外开放（非本机地址 / 反代地址）时关闭', () => {
    expect(createLocalGuard({}).enabled).toBe(true);
    expect(createLocalGuard({ serverHost: '127.0.0.1' }).enabled).toBe(true);
    expect(createLocalGuard({ serverHost: '0.0.0.0' }).enabled).toBe(false);
    expect(createLocalGuard({ serverBaseUrl: 'https://chat.example.com' }).enabled).toBe(false);
  });

  test('CORS：默认只放行本机页面；显式配置才放开', async () => {
    const decide = (guard: ReturnType<typeof createLocalGuard>, origin: string | undefined) =>
      new Promise<boolean | undefined>((resolve) => {
        const fn = guard.corsOrigin;
        if (typeof fn !== 'function') return resolve(undefined);
        fn(origin, (_err, allow) => resolve(allow));
      });

    const local = createLocalGuard({});
    expect(await decide(local, 'http://localhost:18053')).toBe(true);
    expect(await decide(local, undefined)).toBe(true);
    expect(await decide(local, 'https://evil.example')).toBe(false);

    const custom = createLocalGuard({ corsOrigin: 'https://good.example, https://also.example' });
    expect(await decide(custom, 'https://good.example')).toBe(true);
    expect(await decide(custom, 'https://also.example')).toBe(true);
    expect(await decide(custom, 'https://evil.example')).toBe(false);

    expect(await decide(createLocalGuard({ corsOrigin: '*' }), 'https://anything.example')).toBe(true);
    expect(createLocalGuard({ serverHost: '0.0.0.0' }).corsOrigin).toBe('*');
  });

  test('中间件：本机放行，别的 Host / Origin 403', async () => {
    const app = express();
    app.use(createLocalGuard({}).middleware);
    app.get('/ping', (_req, res) => res.send('pong'));
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as net.AddressInfo).port;
    try {
      expect((await request(port, '/ping', { Host: `localhost:${port}` })).status).toBe(200);
      expect((await request(port, '/ping', { Host: `127.0.0.1:${port}`, Origin: `http://localhost:${port}` })).status).toBe(200);
      expect((await request(port, '/ping', { Host: `evil.example:${port}` })).status).toBe(403);
      expect((await request(port, '/ping', { Host: `localhost:${port}`, Origin: 'https://evil.example' })).status).toBe(403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('对外开放时不拦', async () => {
    const app = express();
    app.use(createLocalGuard({ serverHost: '0.0.0.0' }).middleware);
    app.get('/ping', (_req, res) => res.send('pong'));
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as net.AddressInfo).port;
    try {
      expect((await request(port, '/ping', { Host: 'chat.example.com', Origin: 'https://chat.example.com' })).status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('WebServer 默认只监听本机', () => {
  let webServer: WebServer;
  let port: number;

  beforeAll(async () => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    (webServer as any).openFeedbackPage = async () => undefined;
    await webServer.start();
    port = webServer.getPort();
  });

  afterAll(async () => {
    await webServer.stop();
  });

  test('绑定在 127.0.0.1', () => {
    const address = (webServer as any).server.address() as net.AddressInfo;
    expect(address.address).toBe('127.0.0.1');
  });

  test('本机网卡 IP 连不上（别的电脑自然也连不上）', async () => {
    const lanAddress = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    if (!lanAddress) return; // 没有对外网卡（比如断网的沙箱）：没东西可测
    const code = await new Promise<string>((resolve) => {
      const socket = net.connect({ host: lanAddress, port });
      socket.setTimeout(2000, () => { socket.destroy(); resolve('timeout'); });
      socket.on('connect', () => { socket.destroy(); resolve('connected'); });
      socket.on('error', (e: NodeJS.ErrnoException) => resolve(e.code || 'error'));
    });
    expect(code).toBe('ECONNREFUSED');
  });

  test('本机访问正常（localhost / 127.0.0.1 两种写法）', async () => {
    expect((await request(port, '/api/version', { Host: `localhost:${port}` })).status).toBe(200);
    expect((await request(port, '/api/version', { Host: `127.0.0.1:${port}` })).status).toBe(200);
  });

  test('DNS 重绑定：别的域名指到 127.0.0.1 也进不来', async () => {
    const res = await request(port, '/api/threads', { Host: `rebind.evil.example:${port}` });
    expect(res.status).toBe(403);
  });

  test('别的网站的脚本：带外站 Origin 的请求被拒，预检也不放行', async () => {
    const res = await request(port, '/api/threads', { Host: `localhost:${port}`, Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
    const preflight = await request(
      port,
      '/api/threads',
      { Host: `localhost:${port}`, Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
      'OPTIONS'
    );
    expect(preflight.status).toBe(403);
  });

  test('本机页面的跨端口请求照常（比如开发时从别的本机端口调）', async () => {
    const res = await request(port, '/api/version', { Host: `localhost:${port}`, Origin: 'http://localhost:5173' });
    expect(res.status).toBe(200);
  });

  test('Socket.IO 握手同样校验 Host / Origin', async () => {
    const handshake = '/socket.io/?EIO=4&transport=polling';
    expect((await request(port, handshake, { Host: `localhost:${port}` })).status).toBe(200);
    expect((await request(port, handshake, { Host: `rebind.evil.example:${port}` })).status).toBe(403);
    expect((await request(port, handshake, { Host: `localhost:${port}`, Origin: 'https://evil.example' })).status).toBe(403);
  });
});
