/**
 * 端口检查测试：只检查、不抢占
 */

import { jest } from '@jest/globals';
import net from 'net';
import { PortManager } from '../utils/port-manager.js';
import { processManager } from '../utils/process-manager.js';

describe('端口检查', () => {
  const portManager = new PortManager();
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    jest.restoreAllMocks();
    while (closers.length) await closers.pop()!();
  });

  const occupy = (host?: string): Promise<number> =>
    new Promise((resolve) => {
      const server = net.createServer();
      const onListening = (): void => {
        closers.push(() => new Promise((r) => server.close(() => r())));
        resolve((server.address() as net.AddressInfo).port);
      };
      if (host) server.listen(0, host, onListening);
      else server.listen(0, onListening);
    });

  test('空闲端口可用', async () => {
    const port = await occupy();
    await closers.pop()!();
    expect(await portManager.isPortAvailable(port)).toBe(true);
  });

  test('被占用的端口不可用（占在 127.0.0.1 上）', async () => {
    const port = await occupy('127.0.0.1');
    expect(await portManager.isPortAvailable(port)).toBe(false);
  });

  test('被占用的端口不可用（占在所有地址上：另一种占法也要识别）', async () => {
    const port = await occupy();
    expect(await portManager.isPortAvailable(port)).toBe(false);
  });

  test('describeOccupant：说出占着端口的进程；查不到就说未知进程', async () => {
    const spy = jest.spyOn(processManager, 'getPortProcess');
    spy.mockResolvedValueOnce({ pid: 4242, name: 'node', command: 'node server.js' });
    expect(await portManager.describeOccupant(18053)).toBe('node（PID 4242）');

    spy.mockResolvedValueOnce(null);
    expect(await portManager.describeOccupant(18053)).toBe('未知进程');
  });

  test('不再有任何结束进程 / 换端口的能力', () => {
    const api = portManager as unknown as Record<string, unknown>;
    for (const name of ['resolvePortConflict', 'findAlternativePort', 'findAvailablePort', 'forcePort', 'cleanupPort']) {
      expect(api[name]).toBeUndefined();
    }
    expect((processManager as unknown as Record<string, unknown>)['killProcess']).toBeUndefined();
    expect((processManager as unknown as Record<string, unknown>)['forceReleasePort']).toBeUndefined();
  });
});
