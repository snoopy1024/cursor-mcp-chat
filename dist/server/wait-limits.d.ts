/**
 * 等待相关的几个上限（都可以用环境变量调）。
 *
 * 单独放一个文件，是因为 MCP 服务注册工具时就要用到这几个数字，而网页服务（express / socket.io 等）
 * 要等第一次调用工具时才加载——不能为了读几个数字就把整个网页服务拉进内存。
 */
export declare const MAX_WAIT_SECONDS: number;
export declare const MIN_WAIT_SECONDS: number;
export declare const FUSE_IDLE_MS: number;
export declare const MIN_SESSION_TIMEOUT_SECONDS: number;
