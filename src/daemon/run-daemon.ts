/**
 * 后台服务：聊天页端口（默认 18053）的唯一持有者。
 *
 * - 由第一个需要它的 MCP 进程拉起（见 launcher.ts），脱离 Cursor 窗口独立运行；
 * - 严格占用配置的端口：被占了就退出，绝不换端口；并发拉起时输给别人的那个静默退出；
 * - 一段时间没人在用（没有等回复的会话、没有开着的聊天页、没有 MCP 请求）就自己退出，下次用到再拉起。
 */

import { randomBytes } from 'crypto';
import { MCPError, type Config } from '../types/index.js';
import { VERSION } from '../version.js';
import { logger } from '../utils/logger.js';
import { WebServer } from '../server/web-server.js';
import { currentBuildId } from './build-id.js';
import { removeDaemonFile, writeDaemonFile } from './daemon-file.js';
import { registerInternalRoutes } from './internal-routes.js';
import { probeInstance } from './probe.js';
import { DAEMON_PROTOCOL, type DaemonStatus } from './protocol.js';

export interface RunDaemonOptions {
  /** 空闲多久后自动退出（毫秒）；0 = 不退出 */
  idleExitMs: number;
}

/** 默认空闲 10 分钟后退出。MCP_DAEMON_IDLE_MINUTES 可调，0 = 常驻 */
export function defaultIdleExitMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['MCP_DAEMON_IDLE_MINUTES'];
  if (raw === undefined || raw === '') return 10 * 60_000;
  const minutes = Number(raw);
  return Number.isFinite(minutes) && minutes >= 0 ? Math.floor(minutes * 60_000) : 10 * 60_000;
}

const IDLE_CHECK_INTERVAL_MS = 30_000;

/** 纯函数：现在该不该因为空闲而退出 */
export function shouldExitIdle(p: {
  idleExitMs: number;
  now: number;
  lastRequestAt: number;
  waitingSessions: number;
  pageClients: number;
}): boolean {
  if (p.idleExitMs <= 0) return false;
  if (p.waitingSessions > 0 || p.pageClients > 0) return false;
  return p.now - p.lastRequestAt >= p.idleExitMs;
}

const WINNER_GRACE_MS = 6_000;

async function waitForDaemon(port: number, graceMs: number): Promise<boolean> {
  const deadline = Date.now() + graceMs;
  do {
    if ((await probeInstance(port))?.role === 'daemon') return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  return false;
}

/**
 * @returns true = 本进程成了后台服务；false = 端口上已经有一个后台服务在跑，本进程什么都不用做
 */
export async function runDaemon(config: Config, options: RunDaemonOptions): Promise<boolean> {
  const port = config.webPort;

  const already = await probeInstance(port);
  if (already?.role === 'daemon') {
    logger.info(`端口 ${port} 上已经有后台服务（PID ${already.pid ?? '?'}），本进程退出`);
    return false;
  }
  if (already) {
    throw new MCPError(`端口 ${port} 上是旧版 cursor-mcp-chat，请先退出它再启动后台服务`, 'LEGACY_INSTANCE', { port });
  }

  const web = new WebServer(config);
  const token = randomBytes(24).toString('hex');
  const buildId = currentBuildId();
  const startedAt = Date.now();
  let lastRequestAt = startedAt;

  web.setInstanceInfo({ role: 'daemon', protocol: DAEMON_PROTOCOL, buildId, pid: process.pid });

  const status = (): DaemonStatus => ({
    pid: process.pid,
    port: web.getPort(),
    protocol: DAEMON_PROTOCOL,
    version: VERSION,
    buildId,
    startedAt,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    ...web.getActivity()
  });

  const shutdown = (): void => {
    logger.info('后台服务收到关闭请求，开始退出');
    web
      .gracefulStop()
      .catch((error) => logger.warn('关闭网页服务时出错:', error))
      .finally(() => process.exit(0));
  };

  web.mountRoutes((app) =>
    registerInternalRoutes(app, web, {
      token,
      status,
      shutdown,
      onRequest: () => {
        lastRequestAt = Date.now();
      }
    })
  );

  try {
    await web.start();
  } catch (error) {
    // 并发拉起：另一个后台抢先占住了端口——这不是错误，让位即可。
    // 对方可能刚占上端口、还没来得及答话（机器忙时要好几秒），所以给一段宽限期再认，别把它误判成「别的程序」
    if (error instanceof MCPError && error.code === 'PORT_OCCUPIED' && (await waitForDaemon(port, WINNER_GRACE_MS))) {
      logger.info(`端口 ${port} 刚被另一个后台服务占住，本进程退出`);
      return false;
    }
    throw error;
  }

  // 端口占住之后才登记：登记文件里永远是真正在服务的那一个
  writeDaemonFile({ pid: process.pid, port: web.getPort(), token, protocol: DAEMON_PROTOCOL, version: VERSION, buildId, startedAt });
  process.on('exit', () => removeDaemonFile(process.pid));
  logger.info(`后台服务已就绪: http://localhost:${web.getPort()}（PID ${process.pid}，构建 ${buildId}）`);

  if (options.idleExitMs > 0) {
    const timer = setInterval(() => {
      const activity = web.getActivity();
      if (shouldExitIdle({ idleExitMs: options.idleExitMs, now: Date.now(), lastRequestAt, ...activity })) {
        logger.info(`已空闲 ${Math.round(options.idleExitMs / 60_000)} 分钟（没有等回复的会话、没有打开的聊天页），后台服务退出`);
        clearInterval(timer);
        shutdown();
      }
    }, IDLE_CHECK_INTERVAL_MS);
    timer.unref();
  }

  return true;
}
