/**
 * 端口管理器测试
 */

import { jest } from '@jest/globals';
import http from 'http';
import net from 'net';
import { PortManager } from '../utils/port-manager.js';
import { processManager } from '../utils/process-manager.js';
import { APP_NAME, MCPError } from '../types/index.js';

describe('端口管理器', () => {
  let portManager: PortManager;

  beforeEach(() => {
    portManager = new PortManager();
  });

  describe('isPortAvailable', () => {
    test('应该检测端口可用性', async () => {
      // 测试一个很可能可用的端口
      const available = await portManager.isPortAvailable(65432);
      expect(typeof available).toBe('boolean');
    });

    test('应该检测已占用端口', async () => {
      // 创建一个服务器占用端口
      const { createServer } = await import('net');
      const server = createServer();
      
      await new Promise<void>((resolve) => {
        server.listen(0, () => {
          resolve();
        });
      });

      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      
      if (port > 0) {
        const available = await portManager.isPortAvailable(port);
        expect(available).toBe(false);
      }
      
      server.close();
    });
  });

  describe('findAvailablePort', () => {
    test('应该找到可用端口', async () => {
      const port = await portManager.findAvailablePort();
      
      expect(port).toBeGreaterThan(0);
      expect(port).toBeLessThanOrEqual(65535);
    });

    test('应该使用首选端口（如果可用）', async () => {
      // 使用一个很可能可用的高端口
      const preferredPort = 65431;
      const port = await portManager.findAvailablePort(preferredPort);
      
      // 如果首选端口可用，应该返回该端口
      const isPreferredAvailable = await portManager.isPortAvailable(preferredPort);
      if (isPreferredAvailable) {
        expect(port).toBe(preferredPort);
      } else {
        expect(port).not.toBe(preferredPort);
        expect(port).toBeGreaterThan(0);
      }
    });

    test('应该在首选端口不可用时找到替代端口', async () => {
      // 使用一个很可能被占用的端口（如80）
      const preferredPort = 80;
      const port = await portManager.findAvailablePort(preferredPort);
      
      expect(port).toBeGreaterThan(0);
      expect(port).toBeLessThanOrEqual(65535);
      // 由于80端口通常被占用或需要管理员权限，应该返回其他端口
    });
  });

  describe('waitForPortRelease', () => {
    test('应该在端口可用时立即返回', async () => {
      const port = 65429;
      const startTime = Date.now();
      
      await portManager.waitForPortRelease(port, 1000);
      
      const duration = Date.now() - startTime;
      expect(duration).toBeLessThan(500); // 应该很快返回
    });

    test('应该在超时时抛出错误', async () => {
      // 创建一个服务器占用端口
      const { createServer } = await import('net');
      const server = createServer();
      
      await new Promise<void>((resolve) => {
        server.listen(0, () => {
          resolve();
        });
      });

      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      
      if (port > 0) {
        await expect(
          portManager.waitForPortRelease(port, 100)
        ).rejects.toThrow(MCPError);
      }
      
      server.close();
    });
  });

  describe('错误处理', () => {
    test('应该在没有可用端口时抛出错误', async () => {
      // 模拟所有端口都被占用的情况（通过mock）
      const originalIsPortAvailable = portManager.isPortAvailable;
      portManager.isPortAvailable = jest.fn().mockResolvedValue(false);
      
      await expect(portManager.findAvailablePort()).rejects.toThrow(MCPError);
      await expect(portManager.findAvailablePort()).rejects.toThrow('No available ports found');
      
      // 恢复原方法
      portManager.isPortAvailable = originalIsPortAvailable;
    });
  });

  describe('多窗口：不能杀另一个正在运行的实例', () => {
    const closers: Array<() => Promise<void>> = [];
    afterEach(async () => {
      jest.restoreAllMocks();
      while (closers.length) await closers.pop()!();
    });

    const listenHttp = (handler: http.RequestListener): Promise<number> =>
      new Promise((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, () => {
          closers.push(() => new Promise((r) => { server.close(() => r()); (server as any).closeAllConnections?.(); }));
          resolve((server.address() as net.AddressInfo).port);
        });
      });

    const ownProcess = { pid: 4242, name: 'node', command: 'node /x/node_modules/cursor-mcp-chat/dist/cli.js' };

    test('isLiveInstance：/api/version 回答 app = 本应用才算活着的自己', async () => {
      const mine = await listenHttp((_req, res) => res.end(JSON.stringify({ app: APP_NAME, version: '1' })));
      const other = await listenHttp((_req, res) => res.end(JSON.stringify({ app: 'something-else' })));
      const notJson = await listenHttp((_req, res) => res.end('<html>hi</html>'));
      expect(await portManager.isLiveInstance(mine)).toBe(true);
      expect(await portManager.isLiveInstance(other)).toBe(false);
      expect(await portManager.isLiveInstance(notJson)).toBe(false);
    });

    test('isLiveInstance：升级前旧版的响应（只有 version + timestamp）也认作活着的自己', async () => {
      const legacy = await listenHttp((_req, res) => res.end(JSON.stringify({ version: '2.2.0', timestamp: '2026-11-27T00:00:00Z' })));
      const unrelated = await listenHttp((_req, res) => res.end(JSON.stringify({ version: 3 })));
      expect(await portManager.isLiveInstance(legacy)).toBe(true);
      expect(await portManager.isLiveInstance(unrelated)).toBe(false);
    });

    test('isLiveInstance：没人监听 / 连上就断开 = 不是活的', async () => {
      const closed = await listenHttp((_req, res) => res.end('{}'));
      await closers.pop()!();
      expect(await portManager.isLiveInstance(closed)).toBe(false);

      const rude = await new Promise<number>((resolve) => {
        const server = net.createServer((sock) => sock.destroy());
        server.listen(0, () => {
          closers.push(() => new Promise((r) => server.close(() => r())));
          resolve((server.address() as net.AddressInfo).port);
        });
      });
      expect(await portManager.isLiveInstance(rude)).toBe(false);
    });

    test('端口上是另一个窗口里还在响应的实例：绝不终止它，改用别的端口', async () => {
      const port = await listenHttp((_req, res) => res.end(JSON.stringify({ app: APP_NAME })));
      jest.spyOn(processManager, 'getPortProcess').mockResolvedValue(ownProcess);
      const kill = jest.spyOn(processManager, 'forceReleasePort').mockResolvedValue(true);

      const chosen = await portManager.resolvePortConflict(port);

      expect(kill).not.toHaveBeenCalled();
      expect(chosen).not.toBe(port);
    });

    test('端口上是答不上话的僵尸（长得像自己）：照旧清理后沿用这个端口', async () => {
      const zombie = await new Promise<number>((resolve) => {
        const server = net.createServer((sock) => sock.destroy());
        server.listen(0, () => {
          closers.push(() => new Promise((r) => server.close(() => r())));
          resolve((server.address() as net.AddressInfo).port);
        });
      });
      jest.spyOn(processManager, 'getPortProcess').mockResolvedValue(ownProcess);
      const kill = jest.spyOn(processManager, 'forceReleasePort').mockResolvedValue(true);

      const chosen = await portManager.resolvePortConflict(zombie);

      expect(kill).toHaveBeenCalledWith(zombie);
      expect(chosen).toBe(zombie);
    });
  });
});
