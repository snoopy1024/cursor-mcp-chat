/**
 * 后台服务：聊天页端口（默认 18053）的唯一持有者。
 *
 * - 由第一个需要它的 MCP 进程拉起（见 launcher.ts），脱离 Cursor 窗口独立运行；
 * - 严格占用配置的端口：被占了就退出，绝不换端口；并发拉起时输给别人的那个静默退出；
 * - 一段时间没人在用（没有等回复的会话、没有开着的聊天页、没有 MCP 请求）就自己退出，下次用到再拉起。
 */
import { type Config } from '../types/index.js';
export interface RunDaemonOptions {
    /** 空闲多久后自动退出（毫秒）；0 = 不退出 */
    idleExitMs: number;
}
/** 默认空闲 10 分钟后退出。MCP_DAEMON_IDLE_MINUTES 可调，0 = 常驻 */
export declare function defaultIdleExitMs(env?: NodeJS.ProcessEnv): number;
/** 纯函数：现在该不该因为空闲而退出 */
export declare function shouldExitIdle(p: {
    idleExitMs: number;
    now: number;
    lastRequestAt: number;
    waitingSessions: number;
    pageClients: number;
}): boolean;
/**
 * @returns true = 本进程成了后台服务；false = 端口上已经有一个后台服务在跑，本进程什么都不用做
 */
export declare function runDaemon(config: Config, options: RunDaemonOptions): Promise<boolean>;
