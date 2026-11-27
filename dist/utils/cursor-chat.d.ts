/**
 * 读取 Cursor 里某个对话的标题
 *
 * MCP 协议里 Cursor 不会告诉工具“这是哪个对话、叫什么”。但 Cursor 在本机的状态库里
 * 记着每个对话的名字：globalStorage/state.vscdb 的 cursorDiskKV 表，
 * key = composerData:<对话ID>，value(JSON).name = 对话标题。
 * 对话 ID 由钩子（beforeMCPExecution 的 conversation_id）提供。
 *
 * 只读、只取这一个字段；任何失败（没装 sqlite3、库被锁、没有这个对话、标题还没生成）都返回 undefined，
 * 调用方回退到 AI 传的 title。
 */
export declare function cursorStateDbPath(): string | undefined;
export declare function lookupChatName(conversationId: string, dbPath?: string | undefined): Promise<string | undefined>;
//# sourceMappingURL=cursor-chat.d.ts.map