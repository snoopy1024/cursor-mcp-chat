/**
 * 对话认领：把“这次 collect_feedback 来自哪个 Cursor 对话”从钩子传给 MCP 服务
 *
 * MCP 请求里没有对话信息，但 Cursor 的 beforeMCPExecution 钩子在工具真正执行之前一定会先跑完，
 * 而且钩子能拿到 conversation_id。所以：
 *   钩子：算出这次调用参数的指纹 → 写一个认领文件（带对话 ID 和对话标题）
 *   服务：收到 collect_feedback 时用同样的指纹取走认领 → 知道调用方是哪个对话
 *
 * 每个认领一个文件（claims/<指纹>-<时间>-<随机>.json）：写入、取走都是单文件操作，不需要锁，
 * 多个对话同时汇报也不会互相覆盖。
 */
export interface ConversationClaim {
    conversationId: string;
    chatName?: string | undefined;
}
/** 参数的稳定指纹：键排序后再哈希，钩子和服务两边算出来一样 */
export declare function claimKey(args: unknown): string;
export declare const ConversationClaims: {
    put(key: string, claim: ConversationClaim): void;
    /** 取走一个认领（取走即删除，同一个认领只会被一次调用用掉） */
    take(key: string): ConversationClaim | undefined;
};
//# sourceMappingURL=conversation-claims.d.ts.map