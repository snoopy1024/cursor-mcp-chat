// Cursor 钩子入口（postToolUse）：node dist/hooks/queued-hook.js
// 任何异常都放行并输出 {}，绝不能因为钩子出错而影响 AI 的正常工作。
import fs from 'fs';
import path from 'path';
import { disableLegacyMigration, getDataDir } from '../utils/data-dir.js';
import { injectQueued } from './inject-queued.js';
import { markActive } from './thread-activity.js';
import { readHookPayload, writeHookOutput } from './hook-io.js';
/** 调试日志：只在 MCP_HOOK_DEBUG=1 时写文件，且永远不写 stdout */
function debugLog(payload, note) {
    if (process.env['MCP_HOOK_DEBUG'] !== '1')
        return;
    try {
        const root = getDataDir();
        fs.mkdirSync(root, { recursive: true });
        const brief = JSON.stringify(payload).slice(0, 1200);
        fs.appendFileSync(path.join(root, 'hook-debug.log'), `${new Date().toISOString()} ${note} ${brief}\n`);
    }
    catch {
        /* 调试日志写不进去也无所谓 */
    }
}
async function main() {
    disableLegacyMigration();
    const payload = await readHookPayload();
    try {
        const { output, taken } = injectQueued(payload);
        try {
            markActive(payload); // “已结束”的对话里 AI 又动起来了
        }
        catch (error) {
            debugLog(payload, `MARK_ERROR ${error.message}`);
        }
        debugLog(payload, taken.length ? `INJECT x${taken.length}` : 'noop');
        writeHookOutput(output);
    }
    catch (error) {
        debugLog(payload, `ERROR ${error.message}`);
        writeHookOutput({});
    }
    process.exit(0);
}
void main();
//# sourceMappingURL=queued-hook.js.map