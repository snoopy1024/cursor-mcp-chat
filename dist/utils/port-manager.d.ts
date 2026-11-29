/**
 * cursor-mcp-chat - 端口管理工具
 */
/**
 * 端口管理器
 */
export declare class PortManager {
    private readonly bindHost;
    private readonly PORT_RANGE_START;
    private readonly PORT_RANGE_END;
    private readonly MAX_RETRIES;
    /** @param bindHost 服务实际要监听的地址（默认只听本机），探测端口时也用同一个地址 */
    constructor(bindHost?: string);
    /**
     * 检查端口是否可用（增强版本）
     */
    isPortAvailable(port: number): Promise<boolean>;
    /** 试着在 host（不传 = 所有地址）上监听一下这个端口，监听得上就是空的 */
    private probe;
    /**
     * 深度检查端口是否真正可用（包括进程检测）
     */
    isPortTrulyAvailable(port: number): Promise<boolean>;
    /**
     * 智能端口冲突解决
     */
    resolvePortConflict(port: number): Promise<number>;
    /**
     * 这个端口上是不是一个正在正常响应的本应用实例（GET /api/version 返回 app = APP_NAME）。
     * 只有答不上来的才算僵尸，才轮得到清理。
     */
    isLiveInstance(port: number, timeoutMs?: number): Promise<boolean>;
    /**
     * 寻找替代端口
     */
    findAlternativePort(preferredPort: number): Promise<number>;
    /**
     * 查找可用端口（传统方法）
     */
    findAvailablePort(preferredPort?: number): Promise<number>;
    /**
     * 强制使用指定端口
     */
    forcePort(port: number, killProcess?: boolean): Promise<number>;
    /**
     * 等待端口释放（增强版本）
     */
    waitForPortRelease(port: number, timeoutMs?: number): Promise<void>;
    /**
     * 清理指定端口（强制释放并等待）
     */
    cleanupPort(port: number): Promise<void>;
}
