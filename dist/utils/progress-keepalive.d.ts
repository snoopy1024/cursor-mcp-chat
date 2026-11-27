/**
 * 长阻塞 MCP 工具调用的 progress 心跳。
 *
 * 2026-11-27 在 Cursor 里的实测结论（见对话记录）：
 * - Cursor 对单次 tools/call 有 120 秒「空闲」超时，到点发 -32001 并取消调用；
 * - 只有带 progressToken 的 notifications/progress 能重置这个计时，MCP 层的 ping 不行；
 * - 单次调用总时长另有上限（约等于 mcp.json 的 timeout，实测 300s 配置下约 284 秒被重发），
 *   所以阻塞时长必须留出余量，不能无限拉长。
 */
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerNotification, ServerRequest } from '@modelcontextprotocol/sdk/types.js';
type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;
/** progress 心跳间隔（毫秒）。实测 15 秒一次稳定，远小于 120 秒空闲超时 */
export declare const PROGRESS_INTERVAL_MS = 15000;
/** 客户端没给 progressToken 时，单次阻塞的安全上限（秒）：必须小于 120 秒空闲超时 */
export declare const NO_TOKEN_MAX_WAIT_SECONDS = 100;
/** 这次调用是否带了 progressToken（没有就没法用 progress 续命） */
export declare function hasProgressToken(extra: ToolExtra): boolean;
/**
 * 按要求的等待时长，算出本次实际能安全阻塞多久：
 * 有 progressToken 就按要求来；没有则压到 NO_TOKEN_MAX_WAIT_SECONDS 以内。
 */
export declare function safeWaitSeconds(extra: ToolExtra, requestedSeconds: number): number;
/**
 * 开始向客户端定时发送 progress 通知，返回停止函数（可重复调用）。
 * 没有 progressToken 时什么都不做。调用被取消（signal abort）时自动停止。
 */
export declare function startProgressKeepalive(extra: ToolExtra, totalSeconds: number, message: string, intervalMs?: number): () => void;
export {};
//# sourceMappingURL=progress-keepalive.d.ts.map