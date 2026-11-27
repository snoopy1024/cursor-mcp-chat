/**
 * 熔断计时的起点落盘。
 *
 * 熔断是「从这个对话的汇报弹出页面起，用户一直没响应满 1 小时」。起点原来只存在 MCP 进程的内存里，
 * 进程一重启（改配置、Cursor 重载 MCP、换新版本）所有对话的倒计时就一起回到 60:00，看起来像「一会儿又重置了」。
 * 这里把每个对话的起点（和没带对话信息的全局起点）存进数据目录，重启后接着算。
 *
 * 只管读写文件，不管「什么算一次响应」——那是 web-server 的事。
 */
export interface ActivityState {
    /** 没带对话信息的活动（旧版页面等）：对所有对话都算数。没有记录时为 undefined */
    global: number | undefined;
    /** 对话 ID -> 用户最近一次响应这个对话的时刻 */
    threads: Map<string, number>;
}
/** 读出上次存的起点。文件不存在 / 损坏都当没有；已经被删掉的对话丢弃 */
export declare function loadActivity(isKnownThread: (threadId: string) => boolean): ActivityState;
/** 防抖写盘：调用 schedule() 标记「有变化」，2 秒后落盘；stop 时调 flush() 立刻落盘 */
export declare class ActivityWriter {
    private readonly snapshot;
    private timer;
    constructor(snapshot: () => {
        global: number;
        threads: ReadonlyMap<string, number>;
    });
    schedule(): void;
    flush(): void;
}
//# sourceMappingURL=activity-store.d.ts.map