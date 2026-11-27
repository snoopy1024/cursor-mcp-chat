/**
 * 监视“显示执行中的对话，在 Cursor 里是不是早就停了”
 *
 * “AI 执行中”这个状态没有心跳可用：用户在 Cursor 里点了停止 / 对话早就结束了，
 * 没有任何 MCP 调用会告诉我们（stop 钩子也可能没触发过，比如排队指令被别的对话取走后把一个
 * 早已结束的对话重新标成了执行中）。这里定时去问 Cursor 自己：这个对话这一轮还在跑吗？
 *
 * 只处理 working 的对话。等你回复的对话有 wait_feedback 心跳 + stop 钩子，不在这里碰，
 * 免得 Cursor 状态库的字段在别的版本上不一样时，把一个活着、正等你回复的对话误判成已停止。
 *
 * 为了不误伤活着的对话，要同时满足才算“停了”：
 *   1. Cursor 说这一轮没在跑（没有 unfinishedRunAt）
 *   2. 连续 confirmTicks 次检查都是这样（躲开两轮之间的短暂空档，比如 stop 钩子叫回 AI 的瞬间）
 *   3. Agent 的检查点已经 minStaleMs 没刷新（活着的 Agent 每走一步都会刷新）
 * 查不到（没装 sqlite3 / 库被锁 / 没有这条记录）一律当作“不知道”，什么都不改。
 * 万一误判，AI 下一次调用工具时 postToolUse 钩子会把对话拉回执行中。
 */
import type { CursorRunState } from '../../utils/cursor-run-state.js';
export interface WatchedThread {
    id: string;
    conversationId: string;
}
export interface CursorRunWatcherDeps {
    hasClients: () => boolean;
    /** 需要检查的对话：显示执行中、且知道 Cursor 对话 ID 的 */
    candidates: () => WatchedThread[];
    probe: (conversationId: string) => Promise<CursorRunState | undefined>;
    /** 判定这个对话在 Cursor 里已经停了 */
    onStopped: (threadId: string) => void;
    intervalMs?: number;
    confirmTicks?: number;
    minStaleMs?: number;
    now?: () => number;
}
export declare class CursorRunWatcher {
    private readonly deps;
    private timer;
    private ticking;
    /** 线程 ID -> 已经连续几次检查都判定“没在跑” */
    private readonly misses;
    constructor(deps: CursorRunWatcherDeps);
    start(): void;
    stop(): void;
    /** 单次检查（公开给测试）。上一轮还没查完就跳过，不叠加 */
    tick(): Promise<void>;
    private looksStopped;
}
//# sourceMappingURL=cursor-run-watcher.d.ts.map