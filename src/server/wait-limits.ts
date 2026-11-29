/**
 * 等待相关的几个上限（都可以用环境变量调）。
 *
 * 单独放一个文件，是因为 MCP 服务注册工具时就要用到这几个数字，而网页服务（express / socket.io 等）
 * 要等第一次调用工具时才加载——不能为了读几个数字就把整个网页服务拉进内存。
 */

// 单次 wait_feedback 最长阻塞秒数，默认 1200（20 分钟）。阻塞期间由 utils/progress-keepalive 每 15 秒发 progress 心跳，
// 躲过 Cursor 的 120 秒空闲超时；Cursor 自带代码里单次工具调用的总时长上限是 60 分钟，所以最多放到 3300（55 分钟）。
// 一次挂得越久，模型被迫做「继续还是收尾」决定的次数越少。可用 MCP_MAX_WAIT_SECONDS（1~3300）调整。
export const MAX_WAIT_SECONDS = Math.min(3300, Math.max(1, Math.floor(Number(process.env['MCP_MAX_WAIT_SECONDS'])) || 1200));

// AI 传的 wait_seconds 比这个小就抬到这个值（默认等于上限：始终挂满）。设成 1 可以恢复由 AI 自己决定。
export const MIN_WAIT_SECONDS = Math.min(
  MAX_WAIT_SECONDS,
  Math.max(1, Math.floor(Number(process.env['MCP_MIN_WAIT_SECONDS'])) || MAX_WAIT_SECONDS)
);

// 熔断：每个对话各自计时，而且只有一个起点：Cursor 干完活、新汇报弹出网页的那一刻开始倒计时（默认 1 小时）；
// 用户回复并成功发给 Cursor 后倒计时取消（对话进入「AI 工作中」，不再倒计时）；下一次新汇报再重新开始。
// 页面上的点击 / 打字 / 移动鼠标都不算，续等（"."）也不算，否则倒计时会被反复拉回 60:00。
export const FUSE_IDLE_MS = Math.max(5, Math.floor(Number(process.env['MCP_FUSE_IDLE_SECONDS'])) || 3600) * 1000;

// 会话自己的超时下限（秒）：必须比熔断线还长。否则会话在熔断前就到期，AI 会被一条「[待机]」叫醒，白白多一次收尾的机会。
export const MIN_SESSION_TIMEOUT_SECONDS = Math.ceil(FUSE_IDLE_MS / 1000) + 60;
