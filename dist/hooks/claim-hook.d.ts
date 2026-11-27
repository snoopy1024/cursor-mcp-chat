import { HookPayload } from './hook-io.js';
/** tool_input 可能是对象，也可能是 JSON 字符串 */
export declare function toolArgsOf(payload: HookPayload): Record<string, unknown> | undefined;
export declare function claimConversation(payload: HookPayload): Promise<boolean>;
//# sourceMappingURL=claim-hook.d.ts.map