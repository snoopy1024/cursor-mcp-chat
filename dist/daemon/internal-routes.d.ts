/**
 * 后台服务对 MCP 进程开放的内部接口（/internal/*）。
 *
 * 每个 Cursor 窗口的 MCP 进程不再自己开网页服务，而是把工具调用转发到这里。
 * 所有请求都要带令牌（TOKEN_HEADER）：默认只监听本机，但用户把服务开放到局域网时，这是最后一道门。
 */
import express from 'express';
import { type DaemonStatus, type InternalApiHost } from './protocol.js';
export interface InternalApiOptions {
    /** 内部接口的访问令牌 */
    token: string;
    /** 现在的运行状态（GET /internal/status） */
    status: () => DaemonStatus;
    /** 请求关闭后台（POST /internal/shutdown 通过检查后调用；调用方负责真的退出） */
    shutdown: () => void;
    /** 每收到一个通过鉴权的请求就调用一次：后台据此判断「最近有没有人在用」 */
    onRequest?: () => void;
}
export declare function registerInternalRoutes(app: express.Application, host: InternalApiHost, options: InternalApiOptions): void;
