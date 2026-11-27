/**
 * 对话线程存储
 *
 * 目录结构（数据目录见 utils/data-dir.ts，默认是包目录下的 data/threads）：
 *   index.json            线程元信息列表
 *   <threadId>.jsonl      消息流水，一行一条
 *   <threadId>.files/     用户上传的图片
 *
 * 每次操作都重新读盘（不做内存缓存），多个 MCP 进程共享同一目录也不会互相覆盖旧数据。
 */
import { ImageData } from '../../types/index.js';
export type ThreadStatus = 'waiting' | 'working' | 'ended';
export type MessageRole = 'ai' | 'user' | 'system';
/** report=AI 汇报；reply=用户回复；queued=AI 工作中排队的指令；standby=自动待机提示；notice=系统提示 */
export type MessageKind = 'report' | 'reply' | 'queued' | 'standby' | 'notice';
export interface StoredImage {
    name: string;
    type: string;
    size: number;
    file: string;
}
export interface ThreadMessage {
    id: string;
    role: MessageRole;
    kind: MessageKind;
    text: string;
    ts: number;
    images?: StoredImage[] | undefined;
    sessionId?: string | undefined;
    pendingId?: string | undefined;
    delivered?: boolean | undefined;
    /** 排队指令在被 AI 取走之前被用户撤回了 */
    withdrawn?: boolean | undefined;
    count?: number | undefined;
}
export interface ThreadMeta {
    id: string;
    /** 列表里显示的标题：优先是 Cursor 里这个对话的名字，拿不到时用 AI 传的 title */
    title: string;
    titleSource: 'cursor' | 'ai' | 'auto';
    /** 用户在聊天页里手动改过标题：之后不再跟着 Cursor 里的对话名变 */
    userRenamed?: boolean | undefined;
    /** AI 调 collect_feedback 时传的 title，没有对话信息（钩子没装）时靠它归并汇报 */
    aiTitle?: string | undefined;
    /** Cursor 的对话 ID（来自钩子）：同一个对话的汇报一定归到同一个线程，不同对话各自独立 */
    conversationId?: string | undefined;
    processKey?: string | undefined;
    createdAt: number;
    updatedAt: number;
    status: ThreadStatus;
    statusSince: number;
    preview: string;
    messageCount: number;
    lastAiAt: number;
    waitingSessionId?: string | undefined;
    lastSessionId?: string | undefined;
}
export type NewMessage = Omit<ThreadMessage, 'id' | 'ts'> & {
    id?: string;
    ts?: number;
};
/** 取第一行有意义的文字，去掉 Markdown 符号，用于列表预览 */
export declare function makePreview(text: string): string;
/** 没有 AI 传入标题时，用第一条汇报的首行当标题 */
export declare function deriveTitle(text: string): string;
export declare const ThreadStore: {
    list(): ThreadMeta[];
    get(id: string): ThreadMeta | undefined;
    /**
     * 按 AI 传的标题找线程（同时也认显示标题）。
     * unclaimedOnly：只找还没绑定 Cursor 对话 ID 的老线程，用来把它“认领”给第一个带对话 ID 的汇报。
     */
    findByTitle(title: string, opts?: {
        unclaimedOnly?: boolean;
    }): ThreadMeta | undefined;
    findByConversation(conversationId: string): ThreadMeta | undefined;
    /** 没有标题时：同一个 MCP 进程的汇报归到同一个“自动命名”线程 */
    findByProcessKey(processKey: string): ThreadMeta | undefined;
    create(input: {
        title: string;
        titleSource: "cursor" | "ai" | "auto";
        aiTitle?: string | undefined;
        conversationId?: string | undefined;
        processKey?: string | undefined;
    }): ThreadMeta;
    update(id: string, patch: Partial<ThreadMeta>): ThreadMeta | undefined;
    append(id: string, input: NewMessage): ThreadMessage;
    messages(id: string, limit?: number): ThreadMessage[];
    lastMessage(id: string): ThreadMessage | undefined;
    patchMessage(id: string, msgId: string, patch: Partial<ThreadMessage>): ThreadMessage | undefined;
    /** 把用户上传的图片（data URL）写成文件，返回可存进消息里的元信息 */
    saveImages(id: string, msgId: string, images: ImageData[]): StoredImage[];
    /** 页面引用一张已上传的图片（只给了文件名）：确认它真的在这个对话目录里、确实是图片，补全元信息 */
    describeFile(id: string, file: string, name?: string): StoredImage | null;
    /** 校验后返回图片文件的绝对路径（防目录穿越） */
    filePath(id: string, file: string): string | null;
    remove(id: string): boolean;
};
/** 对外（HTTP / Socket）暴露的消息格式：图片带上可访问的 url */
export declare function publicMessage(threadId: string, m: ThreadMessage): Record<string, unknown>;
//# sourceMappingURL=thread-store.d.ts.map