/**
 * 只许本机访问
 *
 * 聊天页没有登录，能连上端口的人就能看到对话内容、回复 AI。所以默认：
 *   1. 只监听 127.0.0.1（别的电脑连不上）；
 *   2. 校验 Host 请求头，挡住“DNS 重绑定”（恶意网页把自己的域名解析到 127.0.0.1 再来读数据）；
 *   3. 校验 Origin 请求头 / CORS，挡住别的网站在浏览器里偷偷调接口。
 *
 * 用户明确开放（MCP_SERVER_HOST 设成非回环地址，或设置了 MCP_SERVER_BASE_URL 走反代）时，
 * 视为“我知道自己在做什么”，这里的校验整体关闭。
 */
import type { IncomingMessage } from 'http';
import type { NextFunction, Request, Response } from 'express';
/** 默认监听地址：只有本机能连 */
export declare const LOOPBACK_BIND_HOST = "127.0.0.1";
interface GuardConfig {
    serverHost?: string | undefined;
    serverBaseUrl?: string | undefined;
    /** MCP_CORS_ORIGIN：显式配置才生效（'*' 或逗号分隔的来源列表），留空 = 只认本机页面 */
    corsOrigin?: string | undefined;
}
/** 这个主机名指向本机吗：localhost、*.localhost、127.x.x.x、::1 */
export declare function isLoopbackHostname(hostname: string): boolean;
/** MCP_SERVER_HOST 是不是回环地址（没设置也算：默认就是回环） */
export declare function isLoopbackBindHost(host: string | undefined): boolean;
/** 实际监听的地址：没指定就只听本机 */
export declare function resolveBindHost(config: Pick<GuardConfig, 'serverHost'>): string;
/** Host 头是不是指向本机 */
export declare function isLocalHostHeader(host: string | undefined): boolean;
/** Origin 头是不是来自本机上的页面 */
export declare function isLocalOrigin(origin: string | undefined): boolean;
type CorsOrigin = string | string[] | ((origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => void);
export interface LocalGuard {
    /** 是否在校验（用户明确开放到别的地址时为 false） */
    readonly enabled: boolean;
    /** express 中间件：Host / Origin 不是本机的请求直接 403 */
    middleware(req: Request, res: Response, next: NextFunction): void;
    /** Socket.IO 握手校验（engine.io 的 allowRequest） */
    allowRequest(req: IncomingMessage, callback: (err: string | null | undefined, success: boolean) => void): void;
    /** 给 cors 包 / Socket.IO 用的 origin 选项 */
    readonly corsOrigin: CorsOrigin;
}
export declare function createLocalGuard(config: GuardConfig): LocalGuard;
export {};
