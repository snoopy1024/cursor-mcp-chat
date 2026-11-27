/**
 * 数据目录
 *
 * 对话记录、排队指令、钩子路由都存在同一个目录里。解析顺序：
 *   1. 环境变量 MCP_FEEDBACK_DATA_DIR（测试 / 手动指定）
 *   2. 包所在目录下的 data/（npm 包装在哪个文件夹，数据就在它旁边的 data/ 里）
 *   3. 包目录不可写时（例如全局安装在系统目录）退回 ~/.mcp-feedback-collector
 *
 * 首次启用 data/ 时，如果旧版本在用户目录留下了数据，会整份复制过来（旧目录保持原样，当作备份）。
 */
export declare const DATA_DIR_NAME = "data";
export declare const LEGACY_DATA_DIR: string;
/**
 * 钩子进程调用：只读用，不负责迁移。
 * 迁移只由 MCP 服务进程做——这样旧版服务还没重启时，钩子仍然读写旧目录，不会和它分叉。
 */
export declare function disableLegacyMigration(): void;
/** 把旧目录复制成新目录：先复制到临时目录再改名，多个进程同时启动也不会拿到半份数据 */
export declare function migrateLegacyData(legacy: string, target: string): boolean;
/** 当前生效的数据目录（不保证已存在，写入方自行 mkdir） */
export declare function getDataDir(): string;
/** 仅测试用：清掉默认目录缓存 */
export declare function resetDataDirCache(): void;
//# sourceMappingURL=data-dir.d.ts.map