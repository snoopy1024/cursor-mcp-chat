/**
 * 弹出系统自带的「选择文件 / 文件夹」对话框，返回真实的本地路径。
 *
 * 网页本身拿不到本地文件的路径（浏览器的安全限制），而 MCP 服务就跑在这台电脑上，
 * 所以由服务端来弹框：用户选完，页面只拿到路径，文件不上传、不复制，AI 直接读原文件。
 *
 * macOS 用 osascript（已实测）；Windows（PowerShell）和 Linux（zenity）是按各自系统的标准做法写的，没在对应系统上跑过。
 */
export type PickKind = 'file' | 'folder';
/** 当前系统没有可用的选择框（比如 Linux 没装 zenity） */
export declare class PickerUnsupportedError extends Error {
}
export interface PickerCommand {
    cmd: string;
    args: string[];
}
export interface RunResult {
    code: number | null;
    stdout: string;
    stderr: string;
    /** 命令根本没找到（ENOENT） */
    missing?: boolean;
}
export type Runner = (cmd: string, args: string[], timeoutMs: number) => Promise<RunResult>;
/** 各系统弹框用的命令；不支持的系统返回 null */
export declare function buildPickerCommand(platform: NodeJS.Platform, kind: PickKind): PickerCommand | null;
/** 命令输出：一行一个路径，去空行、去重 */
export declare function parsePickerOutput(stdout: string): string[];
/**
 * 弹框让用户选，返回选中的路径；点了取消返回 []。
 * 这个系统没有可用的选择框时抛 PickerUnsupportedError；其它失败抛普通 Error。
 */
export declare function pickPaths(kind: PickKind, deps?: {
    platform?: NodeJS.Platform;
    run?: Runner;
}): Promise<string[]>;
//# sourceMappingURL=native-picker.d.ts.map