/**
 * `cursor-mcp-chat status` / `stop`：查看 / 关闭聊天页后台服务。
 */
import type { Config } from '../types/index.js';
export declare function printDaemonStatus(config: Config): Promise<void>;
/**
 * @param force 默认有对话在等回复时拒绝关闭（免得把正在等的回复弄丢）；force 无视它
 * @returns 是否已关闭（或本来就没在运行）
 */
export declare function stopDaemon(config: Config, force?: boolean): Promise<boolean>;
