/**
 * MCP Feedback Collector - 端口管理工具
 */
/**
 * 端口管理器
 */
export declare class PortManager {
    private readonly PORT_RANGE_START;
    private readonly PORT_RANGE_END;
    private readonly MAX_RETRIES;
    /**
     * 检查端口是否可用（增强版本）
     */
    isPortAvailable(port: number): Promise<boolean>;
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
