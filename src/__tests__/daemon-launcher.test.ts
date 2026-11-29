/**
 * 找后台 / 拉起后台的规则（用假的探测和假的进程，不真的开端口）
 */

import { createDefaultConfig } from '../config/index.js';
import { ensureDaemon, type LauncherDeps } from '../daemon/launcher.js';
import type { DaemonFile } from '../daemon/daemon-file.js';
import { DAEMON_PROTOCOL, type DaemonStatus, type InstanceInfo } from '../daemon/protocol.js';
import { APP_NAME, MCPError } from '../types/index.js';

const PORT = 18053;
const BUILD = '2.2.0+100';

const daemonInfo = (over: Partial<InstanceInfo> = {}): InstanceInfo => ({
  app: APP_NAME, version: '2.2.0', role: 'daemon', protocol: DAEMON_PROTOCOL, buildId: BUILD, pid: 111, ...over
});
const daemonFile = (over: Partial<DaemonFile> = {}): DaemonFile => ({
  pid: 111, port: PORT, token: 'tok', protocol: DAEMON_PROTOCOL, version: '2.2.0', buildId: BUILD, startedAt: 1, ...over
});
const statusOf = (over: Partial<DaemonStatus> = {}): DaemonStatus => ({
  pid: 111, port: PORT, protocol: DAEMON_PROTOCOL, version: '2.2.0', buildId: BUILD, startedAt: 1,
  uptimeSeconds: 5, waitingSessions: 0, pageClients: 0, ...over
});

/** 一个可编排的假环境：world 描述端口上现在是谁，各个动作会改变它 */
function setup(initial: {
  instance?: InstanceInfo | undefined;
  file?: DaemonFile | undefined;
  status?: DaemonStatus | undefined;
  portFree?: boolean;
  spawnExit?: number | null;           // 拉起的进程立刻以这个码退出（null = 一直在跑）
  spawnBecomes?: { instance: InstanceInfo; file: DaemonFile }; // 拉起后端口上出现的后台
}) {
  const world = { instance: initial.instance, file: initial.file, portFree: initial.portFree ?? initial.instance === undefined };
  const calls = { spawn: 0, shutdown: 0 };
  const deps: LauncherDeps = {
    probe: async () => world.instance,
    readDaemonFile: () => world.file,
    status: async () => initial.status,
    shutdown: async () => {
      calls.shutdown++;
      world.instance = undefined;
      world.portFree = true;
      return { ok: true };
    },
    spawnDaemon: () => {
      calls.spawn++;
      if (initial.spawnBecomes) {
        world.instance = initial.spawnBecomes.instance;
        world.file = initial.spawnBecomes.file;
        world.portFree = false;
      }
      return { exited: initial.spawnExit === undefined || initial.spawnExit === null ? new Promise(() => undefined) : Promise.resolve(initial.spawnExit) };
    },
    isPortFree: async () => world.portFree,
    describeOccupant: async () => 'Python（PID 777）',
    sleep: async () => undefined,
    buildId: BUILD,
    readyTimeoutMs: 200,
    occupiedGraceMs: 50
  };
  return { deps, calls, world };
}

const config = () => ({ ...createDefaultConfig(), webPort: PORT });
const errorCode = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e instanceof MCPError ? e.code : String(e);
  }
};

describe('ensureDaemon', () => {
  test('端口上已经是同版本的后台：直接用，不拉起也不关', async () => {
    const { deps, calls } = setup({ instance: daemonInfo(), file: daemonFile(), status: statusOf() });
    expect(await ensureDaemon(config(), deps)).toEqual({ port: PORT, token: 'tok' });
    expect(calls).toEqual({ spawn: 0, shutdown: 0 });
  });

  test('端口上是旧版 / 嵌在 MCP 进程里的老实例：报错，不去动它', async () => {
    const { deps, calls } = setup({ instance: daemonInfo({ role: undefined, protocol: undefined, buildId: undefined }) });
    expect(await errorCode(ensureDaemon(config(), deps))).toBe('LEGACY_INSTANCE');
    expect(calls).toEqual({ spawn: 0, shutdown: 0 });
  });

  test('端口被别的程序占着：报错并说出是谁，既不换端口也不拉起', async () => {
    const { deps, calls } = setup({ instance: undefined, portFree: false });
    const err = await ensureDaemon(config(), deps).catch((e: MCPError) => e);
    expect(err).toBeInstanceOf(MCPError);
    expect((err as MCPError).code).toBe('PORT_OCCUPIED');
    expect((err as MCPError).message).toContain('Python（PID 777）');
    expect((err as MCPError).message).toContain('不会换端口');
    expect(calls).toEqual({ spawn: 0, shutdown: 0 });
  });

  test('并发拉起的竞态：探测时端口还空着、随后被别的窗口的后台占上（还没来得及答话）——等它答话后直接用，不误报「被别的程序占用」', async () => {
    const { deps, calls, world } = setup({ instance: undefined, portFree: true });
    world.file = daemonFile({ pid: 666, token: 'raced' });
    let probes = 0;
    deps.probe = async () => {
      probes++;
      if (probes === 1) return undefined; // 第一次探测：后台还没起来
      if (probes <= 4) return undefined;  // 端口已被占上，但后台还没答话
      return daemonInfo({ pid: 666 });     // 之后答话了
    };
    let freeChecks = 0;
    deps.isPortFree = async () => {
      freeChecks++;
      return false; // 第一次探测之后端口就被占了
    };
    deps.status = async () => statusOf({ pid: 666 });

    expect(await ensureDaemon(config(), deps)).toEqual({ port: PORT, token: 'raced' });
    expect(freeChecks).toBe(1);
    expect(calls).toEqual({ spawn: 0, shutdown: 0 });
  });

  test('端口是空的：拉起后台，等它就绪后返回连接信息', async () => {
    const { deps, calls } = setup({
      instance: undefined,
      spawnBecomes: { instance: daemonInfo({ pid: 222 }), file: daemonFile({ pid: 222, token: 'fresh' }) }
    });
    expect(await ensureDaemon(config(), deps)).toEqual({ port: PORT, token: 'fresh' });
    expect(calls.spawn).toBe(1);
  });

  test('拉起的进程启动失败（非 0 退出码）：报错并指向日志', async () => {
    const { deps } = setup({ instance: undefined, spawnExit: 1 });
    const err = await ensureDaemon(config(), deps).catch((e: MCPError) => e);
    expect((err as MCPError).code).toBe('DAEMON_START_FAILED');
    expect((err as MCPError).message).toContain('daemon.log');
  });

  test('并发拉起时输给别人（退出码 0）：不算失败，用赢的那个后台', async () => {
    const { deps } = setup({
      instance: undefined,
      spawnExit: 0,
      spawnBecomes: { instance: daemonInfo({ pid: 333 }), file: daemonFile({ pid: 333, token: 'winner' }) }
    });
    expect(await ensureDaemon(config(), deps)).toEqual({ port: PORT, token: 'winner' });
  });

  test('登记文件是上一个后台留下的旧文件（pid 对不上）：不会拿它的令牌', async () => {
    const { deps } = setup({
      instance: daemonInfo({ pid: 444 }),
      file: daemonFile({ pid: 999, token: 'stale-file' }),
      status: statusOf()
    });
    expect(await errorCode(ensureDaemon(config(), deps))).toBe('DAEMON_UNREACHABLE');
  });

  describe('后台是旧构建 / 旧协议', () => {
    test('旧构建、没人在等：换成新的', async () => {
      const { deps, calls, world } = setup({
        instance: daemonInfo({ buildId: '2.2.0+1' }),
        file: daemonFile(),
        status: statusOf({ buildId: '2.2.0+1', waitingSessions: 0 })
      });
      // 老后台被关掉之后，新后台登记上来
      const spawnOriginal = deps.spawnDaemon;
      deps.spawnDaemon = (cfg) => {
        const spawned = spawnOriginal(cfg);
        world.instance = daemonInfo({ pid: 555 });
        world.file = daemonFile({ pid: 555, token: 'new-daemon' });
        world.portFree = false;
        return spawned;
      };
      expect(await ensureDaemon(config(), deps)).toEqual({ port: PORT, token: 'new-daemon' });
      expect(calls).toEqual({ spawn: 1, shutdown: 1 });
    });

    test('旧构建、但有对话正在等回复：继续用旧的，绝不关', async () => {
      const { deps, calls } = setup({
        instance: daemonInfo({ buildId: '2.2.0+1' }),
        file: daemonFile(),
        status: statusOf({ buildId: '2.2.0+1', waitingSessions: 2 })
      });
      expect(await ensureDaemon(config(), deps)).toEqual({ port: PORT, token: 'tok' });
      expect(calls).toEqual({ spawn: 0, shutdown: 0 });
    });

    test('协议不兼容且有对话正在等：报错，不关', async () => {
      const { deps, calls } = setup({
        instance: daemonInfo({ protocol: DAEMON_PROTOCOL + 1 }),
        file: daemonFile(),
        status: statusOf({ protocol: DAEMON_PROTOCOL + 1, waitingSessions: 1 })
      });
      expect(await errorCode(ensureDaemon(config(), deps))).toBe('DAEMON_BUSY');
      expect(calls).toEqual({ spawn: 0, shutdown: 0 });
    });
  });
});
