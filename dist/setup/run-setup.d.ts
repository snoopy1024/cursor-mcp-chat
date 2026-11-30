/**
 * `cursor-mcp-chat setup`：把本应用接进 Cursor（读写磁盘的部分）。
 *
 * - 写 <cursorDir>/mcp.json 和 hooks.json（默认 ~/.cursor，Mac / Windows 都是这个位置）
 * - 改之前先备份成 .bak-<时间>，内容没变化就不写也不备份
 * - 文件不是合法 JSON 时一个字都不动，直接报错
 */
export interface SetupOptions {
    /** Cursor 配置目录，默认 ~/.cursor */
    cursorDir?: string;
    port?: number;
    /** 撤销之前写入的配置 */
    remove?: boolean;
    /** 在这个目录下生成 .cursor/rules/<名字>.mdc */
    ruleDir?: string;
    dryRun?: boolean;
    nodePath?: string;
    packageRoot?: string;
    /** 额外安装「AI 调 collect_feedback 前响一声」钩子（仅 macOS） */
    sound?: boolean;
    /** 额外安装「MAX / 高成本模式拦截」钩子（需要 Python 3） */
    maxGuard?: boolean;
    /** python3 的绝对路径；不传就在 PATH 里找 */
    pythonPath?: string;
    /** 运行平台，默认 process.platform（测试用） */
    platform?: NodeJS.Platform;
}
export interface FileChange {
    file: string;
    status: 'created' | 'updated' | 'unchanged' | 'removed' | 'skipped';
    backup?: string;
    note?: string;
}
export declare class SetupError extends Error {
}
/** dist/setup/run-setup.js 往上两层就是包根目录 */
export declare function defaultPackageRoot(): string;
/**
 * 写进配置的 node 路径要「升级后还在」：
 * process.execPath 是解析过符号链接的真实路径（Homebrew 下带版本号 .../Cellar/node/25.2.1/bin/node，brew upgrade 后就没了），
 * 所以优先找 PATH 里指向同一个 node 的那条路径（如 /opt/homebrew/bin/node），找不到才用真实路径。
 */
export declare function stableNodePath(execPath?: string, pathEnv?: string | undefined, platform?: NodeJS.Platform): string;
/**
 * 在 PATH 里找 python3（Windows 上找 python.exe），给 --max-guard 用。
 * 写进配置的必须是绝对路径：从 Dock / 开始菜单启动的 Cursor 往往没有完整的 PATH。
 */
export declare function findPython(pathEnv?: string | undefined, platform?: NodeJS.Platform): string | undefined;
/** npx 的临时缓存里的包会被清掉，写进配置的路径很快失效，必须先全局安装 */
export declare function isNpxCache(packageRoot: string): boolean;
export declare function runSetup(options?: SetupOptions): FileChange[];
