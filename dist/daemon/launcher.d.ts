/**
 * 找到后台服务；没有就拉起一个。每个 MCP 进程第一次要用聊天页时调用。
 *
 * 规则（聊天页地址永远只有一个）：
 *   - 端口上已经是后台服务 → 直接用；版本太旧且没人在等 → 换成新的；
 *   - 端口上是旧版 / 嵌在 MCP 进程里的老实例 → 不动它，报错并说明怎么处理；
 *   - 端口被别的程序占着 → 报错并说出是谁，不换端口、不结束它；
 *   - 端口是空的 → 拉起一个脱离窗口的后台进程，等它就绪。
 */
import { type Config } from '../types/index.js';
import { type DaemonFile } from './daemon-file.js';
import { type DaemonStatus, type InstanceInfo, type ShutdownResponse } from './protocol.js';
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
/** 真的拉起后台：脱离当前进程（Cursor 关掉这个窗口、结束 MCP 进程时，后台不受影响），日志写进数据目录 */
export declare function spawnDaemonProcess(config: Config): SpawnedDaemon;
export declare const defaultLauncherDeps: LauncherDeps;
export declare function ensureDaemon(config: Config, deps?: LauncherDeps): Promise<DaemonConnection>;
