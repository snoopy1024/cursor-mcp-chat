/**
 * 对话在 Cursor 里停了：落到线程数据上
 *
 * stop 钩子（独立进程）和网页服务里的 Cursor 运行状态监视都会用到，所以放在这里，
 * 只依赖落盘的线程数据，不依赖 Socket。落盘后由网页服务的对账（HubService.syncExternal）推给页面。
 */
import { Liveness } from './liveness.js';
import { ThreadStore } from './thread-store.js';
/**
 * - 还挂着“等你回复”的：心跳标成 dead，页面立刻把发送按钮置灰；AI 之后重新来等会自动恢复
 * - 还显示“AI 执行中”的：改成已结束，页面不再继续计时
 * 其它状态不动。返回改动后的线程；没改动返回 undefined。
 */
export function stopThread(thread, now = Date.now()) {
    if (thread.status === 'waiting') {
        Liveness.beat(thread.id, 'dead', now);
        return ThreadStore.get(thread.id);
    }
    if (thread.status === 'working') {
        return ThreadStore.update(thread.id, { status: 'ended', statusSince: now, waitingSessionId: undefined });
    }
    return undefined;
}
//# sourceMappingURL=thread-lifecycle.js.map