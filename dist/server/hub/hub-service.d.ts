/**
 * 对话中枢
 *
 * 把“反馈会话”的生命周期事件翻译成聊天线程里的消息，
 * 并通过 Socket.IO 实时推送给聊天页：
 *   hub:thread           线程元信息变化（状态、标题、预览）
 *   hub:message          新消息
 *   hub:message_update   已有消息被更新（例如待机次数累加、排队指令被取走）
 *   hub:thread_removed   线程被删除
 */
import { ImageData } from '../../types/index.js';
import { PendingInstruction } from '../../utils/pending-instruction-store.js';
import { ThreadMeta, StoredImage } from './thread-store.js';
type Emit = (event: string, payload: unknown) => void;
/**
 * 推给页面的线程信息：等你回复的线程多带
 *   deadlineAt  熔断时刻
 *   alive       AI 是否还卡在 wait_feedback 等网页输入（false = Cursor 那边已停止，回复发过去也没人收）
 */
export type ThreadView = ThreadMeta & {
    deadlineAt?: number;
    alive?: boolean;
};
/** 标题最长字数（和 ThreadStore.create 的截断保持一致） */
export declare const MAX_TITLE_LENGTH = 60;
/** 按对话计时的「无人响应就结束」时钟（由 web-server 提供） */
export interface ThreadClock {
    /** 这个对话无人响应、会被结束的时刻（毫秒时间戳） */
    deadlineOf(threadId: string): number | undefined;
    /** 这个对话有了新汇报：重新开始计时 */
    touch(threadId: string): void;
}
export declare class HubService {
    private readonly emit;
    private readonly processKey;
    private readonly clock;
    /** 每个窗口最近使用的线程：AI 续等（work_summary 为 "."）且没带标题时归到它 */
    private readonly lastThreadByClient;
    /** 每个线程上一次推给页面的“指纹”：用来发现钩子 / 别的进程改了状态 */
    private readonly pushed;
    /** 每个窗口汇报过的线程：AI 没说自己是哪个对话时，就当它是这个窗口里的这些对话之一（见 pendingScope） */
    private readonly servedByClient;
    /**
     * @param processKey 默认的窗口标识：网页服务就嵌在 MCP 进程里时就是这个进程；
     *                   由后台服务统一接待多个窗口时，每个请求自己带 clientKey
     */
    constructor(emit: Emit, processKey: string, clock?: ThreadClock);
    /** 记下「这个窗口汇报过这个线程」；窗口太多时丢掉最久没用的 */
    private noteServed;
    /** 等你回复的线程附上熔断时刻和存活状态，页面据此显示剩余 mm:ss / 禁用发送 */
    view(meta: ThreadMeta): ThreadView;
    list(): ThreadView[];
    private static fingerprint;
    private remember;
    private pushThread;
    /**
     * 对账：线程状态可能被本进程之外的人改掉（stop 钩子判定对话结束、别的 MCP 进程、
     * AI 被中止后心跳过期），本进程不会收到回调。定时调用，发现与上次推给页面的不一样就补推。
     * 头一次见到的线程只记录，不推（页面加载时已经拿到了）。
     */
    syncExternal(): void;
    /** 用户在聊天页里改标题。返回新的线程信息；标题为空/对话不存在返回 undefined */
    renameThread(threadId: string, rawTitle: string): ThreadMeta | undefined;
    private pushMessage;
    private pushUpdate;
    /** AI 发起（或续等）一个反馈会话：落一条 AI 消息，线程进入“等你回复” */
    attachSession(p: {
        sessionId: string;
        workSummary: string;
        title?: string | undefined;
        standby: boolean;
        /** 钩子认领到的 Cursor 对话 ID 和对话标题（没装钩子时都没有） */
        conversationId?: string | undefined;
        chatName?: string | undefined;
        /** 发起汇报的窗口（MCP 进程）；不传就当作本进程 */
        clientKey?: string | undefined;
    }): ThreadMeta;
    /** 确认这个对话在 Cursor 里已经停了（见 CursorRunWatcher）：落盘并立刻推给页面 */
    markCursorStopped(threadId: string): void;
    /** 新信息补进线程：绑定对话 ID、记下 AI 的 title、对话在 Cursor 里被改名时跟着改 */
    private identityPatch;
    /** 用户通过页面回复了 AI */
    recordUserReply(p: {
        threadId: string;
        sessionId: string;
        text: string;
        images?: ImageData[] | undefined;
        end?: boolean | undefined;
    }): void;
    /**
     * AI 通过 wait_feedback / poll_feedback 真正拿到了这个会话里用户的回复：做个标记。
     * 没有这个标记的回复，说明 AI 在拿到之前就结束了本轮，Cursor 的 stop 钩子据此叫它回来取（见 hooks/resume-decision.ts）。
     */
    recordReplyDelivered(threadId: string, sessionId: string): void;
    /**
     * 用户发出一条排队指令：写进队列（AI 之后取走）+ 在聊天里记一个气泡。
     * images 是已经存在这个对话目录里的图片（先上传、再引用）。
     */
    queueInstruction(p: {
        threadId: string;
        text: string;
        images?: StoredImage[] | undefined;
    }): PendingInstruction;
    /** AI 工作中（或会话已结束）时，用户排队了一条指令 */
    recordQueued(p: {
        threadId: string;
        text: string;
        pendingId: string;
        images?: StoredImage[] | undefined;
    }): void;
    /**
     * AI 主动取排队指令（check_pending_instructions）时，属于哪些对话：
     *   传了 title（和 collect_feedback 用的同一个）→ 就是那一个对话；
     *   没传 → 这个窗口汇报过的对话。找不到就是空：宁可这次不取，也不替别的对话的 AI 取走。
     */
    pendingScope(title?: string, clientKey?: string): string[];
    /**
     * AI 取走了排队指令：把对应气泡标记为“已送达”（页面上“排队中…”随之消失，和普通消息一样），对话回到“AI 执行中”。
     * 不再往聊天里插系统提示——气泡上的“排队中…”消失就是最好的反馈。
     * 幂等：已经标记过的气泡不会再处理，多个进程（或钩子 + 工具）重复通知也不会重复推送。
     * 对账来晚了、对话这时已经弹出新汇报在等你回复：只标记气泡，不能把它拉回“执行中”
     * （否则输入框会误判成“AI 在工作”，用户没法直接回复）。
     * 同理，取走已经是很久以前的事（页面没开时钩子取走的，页面连上来才补记）：只补气泡，不动对话状态，
     * 不能因为补记一条旧账就把一个早已停掉的对话显示成“执行中”（也不能把“执行中”的计时重新拉长）。
     * items 来自归档时带 consumedAt；刚取走的没有（当作刚刚）。
     */
    recordConsumed(items: readonly (PendingInstruction & {
        consumedAt?: number;
    })[]): void;
    /** 用户在 AI 取走之前撤回了排队指令：气泡标记为“已撤回”（页面据此让它直接消失，消息本身留在记录里）。返回是否成功标记 */
    recordWithdrawn(p: {
        threadId: string;
        pendingId: string;
    }): boolean;
    /** 列表悬停提示里的“最后一句话”：撤回的内容不能还留在那里，改成最后一条没撤回的消息 */
    private refreshPreview;
    /** 会话超时：普通情况记为“自动待机”（同一条气泡累加次数），熔断则结束线程 */
    recordTimeout(p: {
        threadId: string;
        fused: boolean;
        idleMinutes: number;
    }): void;
    private standbyText;
    /** AI 已拿到指令（例如续等时直接带走排队指令） */
    markWorking(threadId: string): void;
    removeThread(threadId: string): boolean;
}
export {};
