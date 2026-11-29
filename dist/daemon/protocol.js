/**
 * 后台服务（daemon）和各个 MCP 进程之间的内部协议。
 *
 * 架构：聊天页只由一个后台进程监听（默认 18053）。每个 Cursor 窗口的 MCP 进程不监听任何端口，
 * 只通过本机 HTTP 把 collect_feedback / wait_feedback / poll_feedback / check_pending_instructions 转发给它。
 */
/** 内部协议版本：请求 / 响应的格式有不兼容改动时加 1（后台和 MCP 进程版本对不上就换掉后台） */
export const DAEMON_PROTOCOL = 1;
/** 内部接口的路径前缀 */
export const INTERNAL_PREFIX = '/internal';
/** 内部接口的访问令牌放在这个请求头里（令牌存在数据目录的 daemon.json，只有本机同一用户读得到） */
export const TOKEN_HEADER = 'x-mcp-chat-token';
