/**
 * 给 AI 的规则模板：让它所有提问 / 汇报都走聊天页，并且一直等到用户回复为空才结束。
 * 写成 Cursor 项目规则（.cursor/rules/*.mdc，alwaysApply）。
 */

import { SERVER_KEY } from './cursor-config.js';

export const RULE_FILE_NAME = `${SERVER_KEY}.mdc`;

export function buildRule(serverKey: string = SERVER_KEY): string {
  return `---
description: 所有提问、汇报都通过 ${serverKey} 聊天页，并一直等到用户回复为空再结束；不留后台任务
alwaysApply: true
---

# 反馈聊天页（${serverKey}）

- 想向用户提问、确认、汇报进度或结果时，一律调用 MCP 工具 \`${serverKey}.collect_feedback\`，不要只在聊天窗口里说完就结束。
  - \`title\`：项目或任务的简短名称；同一个 Cursor 对话每次必须传完全相同的标题。
  - \`work_summary\`：汇报内容，支持 Markdown。
- \`collect_feedback\` 返回 \`session_id\` 后，立刻调用 \`${serverKey}.wait_feedback({ session_id })\`，不要传 \`wait_seconds\`。
  - 返回 \`waiting\` 是正常的：马上再调用一次，直到用户回复，不要写最终回答。
  - 返回 \`timed_out\`：用 \`collect_feedback\` 开一个新会话继续（\`work_summary\` 填 "."，\`title\` 不变）。
- 每轮开始先调用 \`${serverKey}.check_pending_instructions\`（\`title\` 和 \`collect_feedback\` 保持一致）；返回非空就先处理这些指令。
- 准备结束本次请求前，必须再汇报一次并等待回复：用户有内容就继续处理并再汇报；只有用户反馈为空，或明确说结束，才可以结束。

# 不要留下后台任务

- 不要用后台模式启动命令（Shell 的 \`block_until_ms: 0\`），也不要让前台命令超时被自动转入后台（耗时长的命令把 \`block_until_ms\` 设够）。
- 原因：Cursor 会在一轮结束时，为「已结束但没被确认」的后台任务自动发起新一轮对话，白白计一次请求。
- 验证用的临时服务 / 浏览器，写成一个前台脚本（起服务 → 做事 → 关服务）一次跑完；确实用了后台任务，结束前对每个任务调用 \`AwaitShell\`（\`shell_id\` + \`block_until_ms: 0\`）确认一次。
`;
}
