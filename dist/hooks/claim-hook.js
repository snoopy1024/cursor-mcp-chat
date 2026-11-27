// Cursor 钩子入口（beforeMCPExecution，只匹配 collect_feedback）：node dist/hooks/claim-hook.js
//
// 工具真正执行之前，Cursor 会先把这次调用来自哪个对话（conversation_id）告诉钩子。
// 这里查出对话在 Cursor 里的标题，连同参数指纹写成“认领”，MCP 服务收到调用时取走，
// 于是聊天页能显示真实的对话标题，并且把同时开着的多个 Cursor 对话分开。
//
// 无论成功与否都必须放行并输出合法 JSON，绝不能挡住 AI 的汇报。
import { readHookPayload, writeHookOutput } from './hook-io.js';
import { ConversationClaims, claimKey } from '../utils/conversation-claims.js';
import { disableLegacyMigration } from '../utils/data-dir.js';
import { lookupChatName } from '../utils/cursor-chat.js';
/** tool_input 可能是对象，也可能是 JSON 字符串 */
export function toolArgsOf(payload) {
    const raw = payload['tool_input'];
    if (raw && typeof raw === 'object')
        return raw;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object')
                return parsed;
        }
        catch {
            /* 不是 JSON */
        }
    }
    return undefined;
}
export async function claimConversation(payload) {
    const name = payload['tool_name'];
    const conversationId = payload['conversation_id'];
    if (typeof name !== 'string' || !/collect_feedback/.test(name))
        return false;
    if (typeof conversationId !== 'string' || !conversationId)
        return false;
    const args = toolArgsOf(payload);
    if (!args)
        return false;
    const chatName = await lookupChatName(conversationId);
    ConversationClaims.put(claimKey(args), { conversationId, ...(chatName ? { chatName } : {}) });
    return true;
}
async function main() {
    disableLegacyMigration();
    const payload = await readHookPayload();
    try {
        await claimConversation(payload);
    }
    catch {
        /* 认领失败只是退回按 title 归并 */
    }
    writeHookOutput({ permission: 'allow' });
    process.exit(0);
}
// 被测试 import 时不自动执行
if (process.argv[1] && /claim-hook\.(js|ts)$/.test(process.argv[1]))
    void main();
//# sourceMappingURL=claim-hook.js.map