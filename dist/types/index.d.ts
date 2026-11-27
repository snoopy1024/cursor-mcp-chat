/**
 * MCP Feedback Collector - 类型定义
 */
/** 产品名：npm 包名、MCP serverInfo.name、/api/version 里的 app 字段（用来认出「另一个正在运行的自己」） */
export declare const APP_NAME = "cursor-mcp-chat";
/**
 * 默认聊天页端口。不用 5000：macOS 的「AirPlay 接收器」默认占着它，Mac 用户第一次启动就会撞车。
 */
export declare const DEFAULT_WEB_PORT = 18053;
export interface Config {
    webPort: number;
    dialogTimeout: number;
    corsOrigin: string;
    maxFileSize: number;
    logLevel: string;
    serverHost?: string | undefined;
    serverBaseUrl?: string | undefined;
    forcePort?: boolean | undefined;
    killProcessOnPortConflict?: boolean | undefined;
    useFixedUrl?: boolean | undefined;
    cleanupPortOnStart?: boolean | undefined;
}
export interface FeedbackData {
    text?: string;
    images?: ImageData[];
    timestamp: number;
    sessionId: string;
    shouldCloseAfterSubmit?: boolean;
    threadId?: string;
    endConversation?: boolean;
}
export interface ImageData {
    name: string;
    data: string;
    size: number;
    type: string;
}
export type FeedbackSessionStatus = 'waiting' | 'completed' | 'timed_out' | 'cancelled' | 'error' | 'not_found';
export interface FeedbackSessionSnapshot {
    session_id: string;
    status: FeedbackSessionStatus;
    work_summary?: string;
    feedback: FeedbackData[];
    created_at?: number;
    deadline?: number;
    remaining_seconds?: number;
    feedback_url?: string;
    message?: string;
}
export declare class MCPError extends Error {
    code: string;
    details?: unknown | undefined;
    constructor(message: string, code: string, details?: unknown | undefined);
}
export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'silent';
export type MCPLogLevel = 'debug' | 'info' | 'notice' | 'warning' | 'error' | 'critical' | 'alert' | 'emergency';
export interface MCPLogMessage {
    level: MCPLogLevel;
    logger?: string;
    data: unknown;
}
