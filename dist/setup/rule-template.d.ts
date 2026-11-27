/**
 * 给 AI 的规则模板：让它所有提问 / 汇报都走聊天页，并且一直等到用户回复为空才结束。
 * 写成 Cursor 项目规则（.cursor/rules/*.mdc，alwaysApply）。
 */
export declare const RULE_FILE_NAME = "cursor-mcp-chat.mdc";
export declare function buildRule(serverKey?: string): string;
