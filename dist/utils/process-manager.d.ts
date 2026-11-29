/**
 * cursor-mcp-chat - 跨平台进程查询
 *
 * 只用来查「谁占着某个端口」，好在报错时告诉用户；不结束任何进程。
 */
export interface ProcessInfo {
    pid: number;
    name: string;
    command: string;
    port?: number;
}
export declare class ProcessManager {
    private readonly isWindows;
    /** 获取占用指定端口的进程信息 */
    getPortProcess(port: number): Promise<ProcessInfo | null>;
    private getPortProcessWindows;
    private getPortProcessUnix;
}
export declare const processManager: ProcessManager;
