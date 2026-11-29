/**
 * 找到后台服务；没有就拉起一个。每个 MCP 进程第一次要用聊天页时调用。
 *
 * 规则（聊天页地址永远只有一个）：
 *   - 端口上已经是后台服务 → 直接用；版本太旧且没人在等 → 换成新的；
 *   - 端口上是旧版 / 嵌在 MCP 进程里的老实例 → 不动它，报错并说明怎么处理；
 *   - 端口被别的程序占着 → 报错并说出是谁，不换端口、不结束它；
 *   - 端口是空的 → 拉起一个脱离窗口的后台进程，等它就绪。
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { MCPError, type Config } from '../types/index.js';
import { PortManager } from '../utils/port-manager.js';
import { currentBuildId } from './build-id.js';
import { daemonLogPath, readDaemonFile, rotateDaemonLog, type DaemonFile } from './daemon-file.js';
import { probeInstance } from './probe.js';
import { callDaemon } from './http-client.js';
import { DAEMON_PROTOCOL, INTERNAL_PREFIX, type DaemonStatus, type InstanceInfo, type ShutdownResponse } from './protocol.js';
import { logger } from '../utils/logger.js';

export interface DaemonConnection {
  port: number;
  token: string;
}

export interface SpawnedDaemon {
  /** 后台进程退出时给出退出码；一直在跑就一直不 resolve */
  exited: Promise<number | null>;
}

/** 可替换的外部依赖：测试用假的，不真的开进程、开端口 */
export interface LauncherDeps {
  probe(port: number): Promise<InstanceInfo | undefined>;
  readDaemonFile(): DaemonFile | undefined;
  status(conn: DaemonConnection): Promise<DaemonStatus | undefined>;
  shutdown(conn: DaemonConnection): Promise<ShutdownResponse | undefined>;
  spawnDaemon(config: Config): SpawnedDaemon;
  isPortFree(port: number): Promise<boolean>;
  describeOccupant(port: number): Promise<string>;
  sleep(ms: number): Promise<void>;
  buildId: string;
  /** 等后台就绪 / 旧后台退出的最长时间（毫秒） */
  readyTimeoutMs: number;
  /** 端口被占着却认不出是谁时，先等多久再断定「是别的程序」（可能是别的窗口刚拉起、还没来得及答话的后台） */
  occupiedGraceMs: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 真的拉起后台：脱离当前进程（Cursor 关掉这个窗口、结束 MCP 进程时，后台不受影响），日志写进数据目录 */
export function spawnDaemonProcess(config: Config): SpawnedDaemon {
  const logPath = daemonLogPath();
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  rotateDaemonLog();
  const logFd = fs.openSync(logPath, 'a');
  try {
    const entry = process.argv[1];
    if (!entry) throw new MCPError('找不到本程序的入口文件，没法拉起后台服务', 'DAEMON_START_FAILED');
    const child = spawn(process.execPath, [...process.execArgv, entry, 'daemon', '--port', String(config.webPort)], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
      // 不是 stdio：别让后台把自己当成某个 MCP 客户端的子进程去锁 stdout
      env: { ...process.env, MCP_TRANSPORT_MODE: 'daemon' }
    });
    child.unref();
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
      child.once('error', () => resolve(1));
    });
    return { exited };
  } finally {
    fs.closeSync(logFd);
  }
}

const ports = new PortManager();

export const defaultLauncherDeps: LauncherDeps = {
  probe: (port) => probeInstance(port),
  readDaemonFile,
  status: async (conn) => {
    try {
      const res = await callDaemon<DaemonStatus>(conn, 'GET', `${INTERNAL_PREFIX}/status`, undefined, { timeoutMs: 3000 });
      return res.status === 200 ? res.body : undefined;
    } catch {
      return undefined;
    }
  },
  shutdown: async (conn) => {
    try {
      const res = await callDaemon<ShutdownResponse>(conn, 'POST', `${INTERNAL_PREFIX}/shutdown`, {}, { timeoutMs: 3000 });
      return res.body;
    } catch {
      return undefined;
    }
  },
  spawnDaemon: spawnDaemonProcess,
  isPortFree: (port) => ports.isPortAvailable(port),
  describeOccupant: (port) => ports.describeOccupant(port),
  sleep,
  buildId: currentBuildId(),
  readyTimeoutMs: 15_000,
  occupiedGraceMs: 6_000
};

/** 后台刚起来时，登记文件可能比端口晚一点点写出来：等一会儿，并核对 pid 防止读到上一个后台留下的旧文件 */
async function connectionFor(info: InstanceInfo, port: number, deps: LauncherDeps): Promise<DaemonConnection | undefined> {
  for (let i = 0; i < 20; i++) {
    const file = deps.readDaemonFile();
    if (file && file.port === port && (info.pid === undefined || file.pid === info.pid)) return { port, token: file.token };
    await deps.sleep(150);
  }
  return undefined;
}

async function waitUntil(check: () => Promise<boolean>, timeoutMs: number, deps: LauncherDeps): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await deps.sleep(150);
  }
  return check();
}

function legacyInstanceError(port: number, info: InstanceInfo): MCPError {
  return new MCPError(
    `端口 ${port} 上是旧版 cursor-mcp-chat（v${info.version || '?'}，网页服务嵌在某个 Cursor 窗口的 MCP 进程里）。` +
      `聊天页现在只由一个后台服务占用这个端口：请完全退出并重新打开 Cursor（或在 Settings → MCP 里把本服务关掉再打开），让旧进程退出后再试。`,
    'LEGACY_INSTANCE',
    { port, info }
  );
}

export function ensureDaemon(config: Config, deps: LauncherDeps = defaultLauncherDeps): Promise<DaemonConnection> {
  return resolveDaemon(config, deps, true);
}

async function resolveDaemon(config: Config, deps: LauncherDeps, allowRecheck: boolean): Promise<DaemonConnection> {
  const port = config.webPort;
  const existing = await deps.probe(port);

  if (existing) {
    if (existing.role !== 'daemon') throw legacyInstanceError(port, existing);

    const conn = await connectionFor(existing, port, deps);
    const status = conn ? await deps.status(conn) : undefined;
    if (!conn || !status) {
      throw new MCPError(
        `端口 ${port} 上的后台服务连不上（拿不到访问令牌，多半是它和本进程用的数据目录不同）。` +
          `可以运行 \`cursor-mcp-chat stop\` 结束它后重试。`,
        'DAEMON_UNREACHABLE',
        { port }
      );
    }

    const incompatible = status.protocol !== DAEMON_PROTOCOL;
    const stale = status.buildId !== deps.buildId;
    if (!incompatible && !stale) return conn;

    if (status.waitingSessions > 0) {
      // 有 AI 正在等回复：绝不能把后台换掉
      if (!incompatible) {
        logger.info(`后台服务是旧构建（${status.buildId}），但有 ${status.waitingSessions} 个对话正在等回复，暂不替换`);
        return conn;
      }
      throw new MCPError(
        `后台服务的版本（协议 ${status.protocol}）和当前程序（协议 ${DAEMON_PROTOCOL}）不一致，而且有 ${status.waitingSessions} 个对话正在等你回复，所以没有替换它。` +
          `回复完这些对话后再试，或运行 \`cursor-mcp-chat stop\` 强制重启后台。`,
        'DAEMON_BUSY',
        { status }
      );
    }

    logger.info(`后台服务是旧构建（${status.buildId} → ${deps.buildId}），没有人在等回复，换成新的`);
    await deps.shutdown(conn);
    const released = await waitUntil(async () => !(await deps.probe(port)), deps.readyTimeoutMs, deps);
    if (!released) {
      throw new MCPError(`旧的后台服务没有在 ${Math.round(deps.readyTimeoutMs / 1000)} 秒内退出，端口 ${port} 还被占着`, 'DAEMON_START_FAILED', { port });
    }
  }

  if (!(await deps.isPortFree(port))) {
    // 刚才探测时端口还空着、现在被占了：多半是别的窗口同时拉起的后台刚占上端口、还没来得及答话。
    // 先给一段宽限期再认一次，认出来就走正常流程（用它），别把它当成「别的程序」。
    if (allowRecheck) {
      const appeared = await waitUntil(async () => (await deps.probe(port)) !== undefined, deps.occupiedGraceMs, deps);
      if (appeared) return resolveDaemon(config, deps, false);
    }
    // 宽限期过了还是认不出：是别的程序（或者一个答不上话的僵尸）。不动它，让用户决定。
    const who = await deps.describeOccupant(port);
    throw new MCPError(
      `端口 ${port} 被别的程序占用：${who}。聊天页固定使用这个端口，不会换端口，也不会去结束别人的进程。` +
        `请先关掉它，或在 mcp.json 的 env 里用 MCP_WEB_PORT 指定另一个端口。`,
      'PORT_OCCUPIED',
      { port, occupant: who }
    );
  }

  const spawned = deps.spawnDaemon(config);
  let earlyExit: number | null | undefined;
  void spawned.exited.then((code) => {
    earlyExit = code;
  });

  const deadline = Date.now() + deps.readyTimeoutMs;
  while (Date.now() < deadline) {
    const info = await deps.probe(port);
    if (info?.role === 'daemon') {
      const conn = await connectionFor(info, port, deps);
      if (conn) return conn;
    }
    // 退出码 0 = 并发拉起时输给了别人（别人已经占住端口），继续等；非 0 = 真的起不来
    if (earlyExit !== undefined && earlyExit !== 0) {
      throw new MCPError(`后台服务启动失败（退出码 ${earlyExit}），详情见日志：${daemonLogPath()}`, 'DAEMON_START_FAILED', { port, exitCode: earlyExit });
    }
    await deps.sleep(150);
  }
  throw new MCPError(`后台服务没有在 ${Math.round(deps.readyTimeoutMs / 1000)} 秒内就绪，详情见日志：${daemonLogPath()}`, 'DAEMON_START_FAILED', { port });
}
