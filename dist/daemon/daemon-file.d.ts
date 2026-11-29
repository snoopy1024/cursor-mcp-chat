/**
 * 后台服务的登记文件（数据目录下的 daemon.json）：
 * 后台启动成功、真的占住端口之后才写；MCP 进程读它拿到访问令牌。退出时只删自己写的那份。
 */
export interface DaemonFile {
    pid: number;
    port: number;
    /** 访问内部接口的令牌（启动时随机生成） */
    token: string;
    protocol: number;
    version: string;
    buildId: string;
    startedAt: number;
}
export declare const daemonFilePath: () => string;
export declare const daemonLogPath: () => string;
export declare function writeDaemonFile(info: DaemonFile): void;
export declare function readDaemonFile(): DaemonFile | undefined;
/** 只删属于这个进程的登记（别的后台刚接手时，不能把人家的删了） */
export declare function removeDaemonFile(pid?: number): void;
/** 日志超过上限就换成 .old（只留一份），免得后台长期运行把磁盘写满 */
export declare function rotateDaemonLog(maxBytes?: number): void;
