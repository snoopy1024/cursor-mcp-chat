/**
 * Cursor 配置的纯合并逻辑（不碰磁盘）：往 mcp.json / hooks.json 里加上、或撤掉本应用的条目。
 *
 * 原则：只动属于我们的条目，别人的 MCP 和钩子原样保留；重复运行不会产生重复条目。
 */
/** mcp.json 里 MCP 服务的名字（同时也是 AI 看到的工具前缀） */
export declare const SERVER_KEY = "cursor-mcp-chat";
export interface SetupTarget {
    /** node 可执行文件的绝对路径：Cursor 从 Dock / 开始菜单启动时 PATH 往往不全，所以不写裸的 "node" */
    nodePath: string;
    /** 包根目录（里面有 dist/） */
    packageRoot: string;
    /** 聊天页端口；不传就用程序默认值，配置里不写 */
    port?: number;
    /** 可选钩子：AI 调 collect_feedback 前响一声（hooks/feedback-sound，仅 macOS） */
    sound?: boolean;
    /** 可选钩子：Cursor 开着 MAX / 高成本模式时拦截提问和 MCP 调用（hooks/max-guard，需要 Python 3） */
    maxGuard?: boolean;
    /** python3 可执行文件的绝对路径；maxGuard 为 true 时必填 */
    pythonPath?: string;
}
type Json = Record<string, any>;
interface HookEntry {
    command: string;
    matcher?: string;
    timeout?: number;
    loop_limit?: number;
    [key: string]: unknown;
}
/** 命令行参数里有空白或 shell 特殊字符就用双引号包起来（sh 和 cmd 都认） */
export declare function quoteArg(arg: string): string;
/** 启动 MCP 进程时给 node 的内存参数（见 mergeMcpConfig） */
export declare const NODE_MEMORY_FLAG = "--max-semi-space-size=1";
export declare const cliPath: (t: SetupTarget) => string;
export declare const hookPath: (t: SetupTarget, file: string) => string;
/** 可选钩子的脚本在包根目录的 hooks/ 下（不参与编译），每个钩子一个文件夹 */
export declare const soundDir: (t: Pick<SetupTarget, "packageRoot">) => string;
export declare const soundScriptPath: (t: Pick<SetupTarget, "packageRoot">) => string;
export declare const soundAssetPath: (t: Pick<SetupTarget, "packageRoot">) => string;
export declare const maxGuardPath: (t: Pick<SetupTarget, "packageRoot">) => string;
export declare function buildHookEntries(t: SetupTarget): Array<{
    event: string;
    entry: HookEntry;
}>;
export declare function mergeMcpConfig(existing: Json | undefined, t: SetupTarget): Json;
export declare function removeFromMcpConfig(existing: Json | undefined): Json;
export declare function mergeHooksConfig(existing: Json | undefined, t: SetupTarget): Json;
export declare function removeFromHooksConfig(existing: Json | undefined): Json;
export {};
