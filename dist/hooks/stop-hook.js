// Cursor 钩子入口（stop）：node dist/hooks/stop-hook.js
// AI 这一轮结束时触发：网页对话明明还在等 / 还有没送到的消息，就用 followup_message 把 AI 叫回来。
// 任何异常都放行并输出 {}，绝不能因为钩子出错而卡住 Cursor 或者让对话停不下来。
import fs from 'fs';
import path from 'path';
import { disableLegacyMigration, getDataDir } from '../utils/data-dir.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';
import { readHookPayload, writeHookOutput } from './hook-io.js';
import { resolveConversationThread } from './route-map.js';
import { markStopped } from './thread-activity.js';
import { DEFAULT_MAX_RESUMES, DEFAULT_REPLY_GRACE_MS, decideResume } from './resume-decision.js';
/** 熔断线要和 web-server 保持一致：同一个环境变量，同一个默认值（1 小时） */
function fuseMs() {
    return Math.max(10, Math.floor(Number(process.env['MCP_FUSE_IDLE_SECONDS'])) || 3600) * 1000;
}
function maxResumes() {
    const n = Math.floor(Number(process.env['MCP_STOP_HOOK_MAX_RESUMES']));
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MAX_RESUMES;
}
/** 调试日志：只在 MCP_HOOK_DEBUG=1 时写文件，且永远不写 stdout */
function debugLog(payload, note) {
    if (process.env['MCP_HOOK_DEBUG'] !== '1')
        return;
    try {
        const root = getDataDir();
        fs.mkdirSync(root, { recursive: true });
        const brief = JSON.stringify(payload).slice(0, 1200);
        fs.appendFileSync(path.join(root, 'hook-debug.log'), `${new Date().toISOString()} stop ${note} ${brief}\n`);
    }
    catch {
        /* 调试日志写不进去也无所谓 */
    }
}
/** 钩子命令行里的 --tool-prefix <mcp 名字>（setup 写入）；只接受安全字符，其他一律当没传 */
export function toolPrefixFromArgs(argv = process.argv) {
    const i = argv.indexOf('--tool-prefix');
    const v = i >= 0 ? argv[i + 1] : undefined;
    return v && /^[\w.-]{1,64}$/.test(v) ? v : '';
}
export function resumeFor(payload, now = Date.now()) {
    const thread = resolveConversationThread(payload);
    const status = typeof payload['status'] === 'string' ? payload['status'] : 'completed';
    const loopCount = typeof payload['loop_count'] === 'number' ? payload['loop_count'] : 0;
    return decideResume({
        status,
        loopCount,
        thread,
        messages: thread ? ThreadStore.messages(thread.id, 5) : [],
        hasPending: thread ? PendingInstructionStore.hasPendingForThreads([thread.id]) : false,
        now,
        fuseMs: fuseMs(),
        maxResumes: maxResumes(),
        replyGraceMs: DEFAULT_REPLY_GRACE_MS,
        imagePath: (threadId, file) => ThreadStore.filePath(threadId, file),
        toolPrefix: toolPrefixFromArgs()
    });
}
async function main() {
    disableLegacyMigration();
    const payload = await readHookPayload();
    try {
        const out = resumeFor(payload);
        // 没把 AI 叫回去 = 这个对话在 Cursor 里确实停了，让网页知道（失败不影响放行）
        if (!out) {
            try {
                markStopped(payload);
            }
            catch (error) {
                debugLog(payload, `MARK_ERROR ${error.message}`);
            }
        }
        debugLog(payload, out ? 'RESUME' : 'STOPPED');
        writeHookOutput(out ? { followup_message: out.followup_message } : {});
    }
    catch (error) {
        debugLog(payload, `ERROR ${error.message}`);
        writeHookOutput({});
    }
    process.exit(0);
}
// 只在被 Cursor 当脚本启动时自动执行；被测试 import 时不执行
if (process.argv[1] && /stop-hook\.[cm]?[jt]s$/.test(process.argv[1])) {
    void main();
}
