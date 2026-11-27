/**
 * MCP Feedback Collector - 类型定义
 */
/** 产品名：npm 包名、MCP serverInfo.name、/api/version 里的 app 字段（用来认出「另一个正在运行的自己」） */
export const APP_NAME = 'cursor-mcp-chat';
/**
 * 默认聊天页端口。不用 5000：macOS 的「AirPlay 接收器」默认占着它，Mac 用户第一次启动就会撞车。
 */
export const DEFAULT_WEB_PORT = 18053;
// 错误类型
export class MCPError extends Error {
    code;
    details;
    constructor(message, code, details) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = 'MCPError';
    }
}
