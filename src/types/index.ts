/**
 * MCP Feedback Collector - 类型定义
 */

/** 产品名：npm 包名、MCP serverInfo.name、/api/version 里的 app 字段（用来认出「另一个正在运行的自己」） */
export const APP_NAME = 'cursor-mcp-chat';

/**
 * 默认聊天页端口。不用 5000：macOS 的「AirPlay 接收器」默认占着它，Mac 用户第一次启动就会撞车。
 */
export const DEFAULT_WEB_PORT = 18053;

// 基础配置类型
export interface Config {
  webPort: number;
  dialogTimeout: number;
  corsOrigin: string;
  maxFileSize: number;
  logLevel: string;
  // 新增：服务器主机配置
  serverHost?: string | undefined;
  serverBaseUrl?: string | undefined;
  // 新增：URL和端口优化配置
  forcePort?: boolean | undefined;           // 强制使用指定端口
  killProcessOnPortConflict?: boolean | undefined;  // 自动终止占用进程
  useFixedUrl?: boolean | undefined;         // 使用固定URL，不带会话参数
  cleanupPortOnStart?: boolean | undefined;  // 启动时清理端口
}

// 反馈数据类型
export interface FeedbackData {
  text?: string;
  images?: ImageData[];
  timestamp: number;
  sessionId: string;
  shouldCloseAfterSubmit?: boolean; // 提交后是否关闭页面
  threadId?: string;                // 新版聊天页：所属对话线程
  endConversation?: boolean;        // 新版聊天页：本次回复同时结束对话
}

// 图片数据类型
export interface ImageData {
  name: string;
  data: string; // Base64编码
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

// 错误类型
export class MCPError extends Error {
  constructor(
    message: string,
    public code: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'MCPError';
  }
}

// 日志级别类型
export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'silent';

// MCP日志级别类型
export type MCPLogLevel = 'debug' | 'info' | 'notice' | 'warning' | 'error' | 'critical' | 'alert' | 'emergency';

// MCP日志消息类型
export interface MCPLogMessage {
  level: MCPLogLevel;
  logger?: string;
  data: unknown;
}
