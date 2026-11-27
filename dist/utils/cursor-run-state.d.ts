/**
 * 读取 Cursor 里某个对话“这一轮还在不在跑”
 *
 * Cursor 把每个对话的实时状态记在本机状态库（和对话标题同一张表）：
 *   cursorDiskKV 的 composerData:<对话ID>，value(JSON) 里
 *   - unfinishedRunAt                      有值 = 这一轮 Agent 还没结束；没有 = 已结束 / 被终止
 *   - conversationCheckpointLastUpdatedAt  Agent 每走一步都会刷新
 *
 * 不用 status 字段：实测两个正在运行的对话它也是 "aborted"，不可靠。
 *
 * 只读、只取这两个字段；任何失败（没装 sqlite3、库被锁、没有这个对话）都返回 undefined = 不知道，
 * 调用方不应据此改任何状态。
 */
export interface CursorRunState {
    /** Cursor 里这个对话的这一轮 Agent 是否还没结束 */
    running: boolean;
    /** Agent 最近一次落检查点的时间（毫秒时间戳）；没有记录为 undefined */
    checkpointAt: number | undefined;
}
/** 纯函数：解析查询输出。没有这条记录（空输出）/ 格式不对 → undefined */
export declare function parseRunState(raw: string | undefined): CursorRunState | undefined;
export declare function lookupRunState(conversationId: string, dbPath?: string | undefined): Promise<CursorRunState | undefined>;
//# sourceMappingURL=cursor-run-state.d.ts.map