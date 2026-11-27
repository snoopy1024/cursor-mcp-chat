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
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
/** dist/utils/data-dir.js（或 src/utils/data-dir.ts）往上两层就是包根目录 */
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DATA_DIR_NAME = 'data';
export const LEGACY_DATA_DIR = path.join(os.homedir(), '.mcp-feedback-collector');
let cachedDefault;
let migrationEnabled = true;
/**
 * 钩子进程调用：只读用，不负责迁移。
 * 迁移只由 MCP 服务进程做——这样旧版服务还没重启时，钩子仍然读写旧目录，不会和它分叉。
 */
export function disableLegacyMigration() {
    migrationEnabled = false;
}
function isWritable(dir) {
    try {
        fs.accessSync(dir, fs.constants.W_OK);
        return true;
    }
    catch {
        return false;
    }
}
/** 把旧目录复制成新目录：先复制到临时目录再改名，多个进程同时启动也不会拿到半份数据 */
export function migrateLegacyData(legacy, target) {
    if (fs.existsSync(target) || !fs.existsSync(legacy))
        return false;
    const staging = `${target}.migrating-${process.pid}`;
    try {
        fs.cpSync(legacy, staging, {
            recursive: true,
            filter: (src) => !/\.(tmp|log)$/.test(src) && !src.endsWith('.lock'),
        });
        fs.renameSync(staging, target);
        return true;
    }
    catch {
        // 别的进程抢先迁完了（目标已存在）或复制失败：都不影响使用，清掉临时目录即可
        fs.rmSync(staging, { recursive: true, force: true });
        return false;
    }
}
function defaultDir() {
    if (cachedDefault)
        return cachedDefault;
    const inPackage = path.join(PACKAGE_ROOT, DATA_DIR_NAME);
    const writable = fs.existsSync(inPackage) ? isWritable(inPackage) : isWritable(PACKAGE_ROOT);
    if (!writable)
        return (cachedDefault = LEGACY_DATA_DIR);
    if (migrationEnabled) {
        migrateLegacyData(LEGACY_DATA_DIR, inPackage);
    }
    else if (!fs.existsSync(inPackage) && fs.existsSync(LEGACY_DATA_DIR)) {
        return LEGACY_DATA_DIR; // 还没迁移：先沿用旧目录，不缓存（服务一迁移完就切过去）
    }
    return (cachedDefault = inPackage);
}
/** 当前生效的数据目录（不保证已存在，写入方自行 mkdir） */
export function getDataDir() {
    return process.env['MCP_FEEDBACK_DATA_DIR'] || defaultDir();
}
/** 仅测试用：清掉默认目录缓存 */
export function resetDataDirCache() {
    cachedDefault = undefined;
    migrationEnabled = true;
}
//# sourceMappingURL=data-dir.js.map