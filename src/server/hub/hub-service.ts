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

import { randomUUID } from 'crypto';
import { ImageData } from '../../types/index.js';
import { PendingInstruction, PendingInstructionStore } from '../../utils/pending-instruction-store.js';
import { ThreadStore, ThreadMeta, ThreadMessage, StoredImage, publicMessage, deriveTitle } from './thread-store.js';
import { Liveness } from './liveness.js';
import { stopThread } from './thread-lifecycle.js';

type Emit = (event: string, payload: unknown) => void;

/**
 * 推给页面的线程信息：等你回复的线程多带
 *   deadlineAt  熔断时刻
 *   alive       AI 是否还卡在 wait_feedback 等网页输入（false = Cursor 那边已停止，回复发过去也没人收）
 */
export type ThreadView = ThreadMeta & { deadlineAt?: number; alive?: boolean };

/** 标题最长字数（和 ThreadStore.create 的截断保持一致） */
export const MAX_TITLE_LENGTH = 60;

/** 按对话计时的「无人响应就结束」时钟（由 web-server 提供） */
export interface ThreadClock {
  /** 这个对话无人响应、会被结束的时刻（毫秒时间戳） */
  deadlineOf(threadId: string): number | undefined;
  /** 这个对话有了新汇报：重新开始计时 */
  touch(threadId: string): void;
}

const NO_CLOCK: ThreadClock = { deadlineOf: () => undefined, touch: () => undefined };

export class HubService {
  /** 本进程最近使用的线程：AI 续等（work_summary 为 "."）且没带标题时归到它 */
  private lastThreadId: string | undefined;
  /** 每个线程上一次推给页面的“指纹”：用来发现钩子 / 别的进程改了状态 */
  private readonly pushed = new Map<string, string>();

  constructor(
    private readonly emit: Emit,
    private readonly processKey: string,
    private readonly clock: ThreadClock = NO_CLOCK
  ) {}

  /** 等你回复的线程附上熔断时刻和存活状态，页面据此显示剩余 mm:ss / 禁用发送 */
  view(meta: ThreadMeta): ThreadView {
    if (meta.status !== 'waiting') return meta;
    const deadlineAt = this.clock.deadlineOf(meta.id);
    const alive = Liveness.isAlive(meta.id);
    return deadlineAt === undefined ? { ...meta, alive } : { ...meta, deadlineAt, alive };
  }

  list(): ThreadView[] {
    return ThreadStore.list().map((t) => this.remember(this.view(t)));
  }

  private static fingerprint(v: ThreadView): string {
    return [v.status, v.statusSince, v.waitingSessionId ?? '', v.alive ?? '', v.title, v.updatedAt].join('|');
  }

  private remember(view: ThreadView): ThreadView {
    this.pushed.set(view.id, HubService.fingerprint(view));
    return view;
  }

  private pushThread(meta: ThreadMeta | undefined): void {
    if (meta) this.emit('hub:thread', this.remember(this.view(meta)));
  }

  /**
   * 对账：线程状态可能被本进程之外的人改掉（stop 钩子判定对话结束、别的 MCP 进程、
   * AI 被中止后心跳过期），本进程不会收到回调。定时调用，发现与上次推给页面的不一样就补推。
   * 头一次见到的线程只记录，不推（页面加载时已经拿到了）。
   */
  syncExternal(): void {
    for (const meta of ThreadStore.list()) {
      const view = this.view(meta);
      const fp = HubService.fingerprint(view);
      const prev = this.pushed.get(meta.id);
      this.pushed.set(meta.id, fp);
      if (prev !== undefined && prev !== fp) this.emit('hub:thread', view);
    }
  }

  /** 用户在这个对话里有操作，熔断时刻往后推了：只推时刻，不刷整条线程信息 */
  pushDeadline(threadId: string): void {
    const meta = ThreadStore.get(threadId);
    if (!meta || meta.status !== 'waiting') return;
    const deadlineAt = this.clock.deadlineOf(threadId);
    if (deadlineAt !== undefined) this.emit('hub:deadline', { id: threadId, deadlineAt });
  }

  /** 用户在聊天页里改标题。返回新的线程信息；标题为空/对话不存在返回 undefined */
  renameThread(threadId: string, rawTitle: string): ThreadMeta | undefined {
    const title = (rawTitle || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
    const thread = ThreadStore.get(threadId);
    if (!title || !thread) return undefined;
    const patch: Partial<ThreadMeta> = { title, userRenamed: true };
    // 原来的标题就是 AI 传的 title：留一份，AI 之后还用它汇报时才能归到这个对话
    if (!thread.aiTitle && thread.titleSource === 'ai') patch.aiTitle = thread.title;
    const meta = ThreadStore.update(threadId, patch);
    this.pushThread(meta);
    return meta;
  }

  private pushMessage(threadId: string, message: ThreadMessage): void {
    this.emit('hub:message', { threadId, message: publicMessage(threadId, message) });
  }

  private pushUpdate(threadId: string, message: ThreadMessage): void {
    this.emit('hub:message_update', { threadId, message: publicMessage(threadId, message) });
  }

  /** AI 发起（或续等）一个反馈会话：落一条 AI 消息，线程进入“等你回复” */
  attachSession(p: {
    sessionId: string;
    workSummary: string;
    title?: string | undefined;
    standby: boolean;
    /** 钩子认领到的 Cursor 对话 ID 和对话标题（没装钩子时都没有） */
    conversationId?: string | undefined;
    chatName?: string | undefined;
  }): ThreadMeta {
    const title = p.title?.trim();
    const chatName = p.chatName?.trim();
    let thread: ThreadMeta | undefined;
    if (p.conversationId) {
      // 知道是哪个 Cursor 对话：严格按对话归并；同名 title 的另一个对话不会被混进来
      thread = ThreadStore.findByConversation(p.conversationId);
      if (!thread && title) thread = ThreadStore.findByTitle(title, { unclaimedOnly: true }); // 认领老线程
    } else if (title) {
      thread = ThreadStore.findByTitle(title);
    } else if (p.standby && this.lastThreadId) {
      thread = ThreadStore.get(this.lastThreadId);
    } else {
      thread = ThreadStore.findByProcessKey(this.processKey);
    }
    if (!thread) {
      thread = ThreadStore.create({
        title: chatName || title || deriveTitle(p.workSummary),
        titleSource: chatName ? 'cursor' : title ? 'ai' : 'auto',
        aiTitle: title,
        conversationId: p.conversationId,
        processKey: this.processKey,
      });
    }
    this.lastThreadId = thread.id;

    // 续等不产生新的 AI 气泡，除非这是线程里的第一条消息
    if (!p.standby || !ThreadStore.lastMessage(thread.id)) {
      const text = p.standby ? '（AI 正在等待你的回复）' : p.workSummary;
      const msg = ThreadStore.append(thread.id, { role: 'ai', kind: 'report', text, sessionId: p.sessionId });
      this.pushMessage(thread.id, msg);
    }

    // 新汇报弹出页面的这一刻起，这个对话重新计 1 小时；续等（"."）不重置
    if (!p.standby) this.clock.touch(thread.id);

    const meta = ThreadStore.update(thread.id, {
      status: 'waiting',
      statusSince: Date.now(),
      waitingSessionId: p.sessionId,
      lastSessionId: p.sessionId,
      ...this.identityPatch(thread, { title, chatName, conversationId: p.conversationId }),
    });
    // AI 刚调用过 collect_feedback，马上会去 wait_feedback：从现在起计“还活着”
    Liveness.beat(thread.id, 'idle');
    this.pushThread(meta);
    return meta ?? thread;
  }

  /** 确认这个对话在 Cursor 里已经停了（见 CursorRunWatcher）：落盘并立刻推给页面 */
  markCursorStopped(threadId: string): void {
    const thread = ThreadStore.get(threadId);
    if (!thread) return;
    this.pushThread(stopThread(thread) ?? ThreadStore.get(threadId));
  }

  /** 新信息补进线程：绑定对话 ID、记下 AI 的 title、对话在 Cursor 里被改名时跟着改 */
  private identityPatch(
    thread: ThreadMeta,
    info: { title: string | undefined; chatName: string | undefined; conversationId: string | undefined }
  ): Partial<ThreadMeta> {
    const patch: Partial<ThreadMeta> = {};
    if (info.conversationId && thread.conversationId !== info.conversationId) patch.conversationId = info.conversationId;
    if (info.title && !thread.aiTitle) patch.aiTitle = info.title;
    // 用户手动改过标题的，不再跟着 Cursor 里的对话名走
    if (info.chatName && !thread.userRenamed && thread.title !== info.chatName) {
      patch.title = info.chatName;
      patch.titleSource = 'cursor';
      if (!thread.aiTitle && !patch.aiTitle && thread.titleSource === 'ai') patch.aiTitle = thread.title;
    }
    return patch;
  }

  /** 用户通过页面回复了 AI */
  recordUserReply(p: {
    threadId: string;
    sessionId: string;
    text: string;
    images?: ImageData[] | undefined;
    end?: boolean | undefined;
  }): void {
    if (!ThreadStore.get(p.threadId)) return;
    const id = randomUUID();
    const stored = p.images?.length ? ThreadStore.saveImages(p.threadId, id, p.images) : undefined;
    const msg = ThreadStore.append(p.threadId, {
      id,
      role: 'user',
      kind: 'reply',
      text: p.text,
      images: stored,
      sessionId: p.sessionId,
    });
    this.pushMessage(p.threadId, msg);
    const meta = ThreadStore.update(p.threadId, {
      status: p.end ? 'ended' : 'working',
      statusSince: Date.now(),
      waitingSessionId: undefined,
    });
    this.pushThread(meta);
  }

  /**
   * AI 通过 wait_feedback / poll_feedback 真正拿到了这个会话里用户的回复：做个标记。
   * 没有这个标记的回复，说明 AI 在拿到之前就结束了本轮，Cursor 的 stop 钩子据此叫它回来取（见 hooks/resume-decision.ts）。
   */
  recordReplyDelivered(threadId: string, sessionId: string): void {
    const reply = ThreadStore.messages(threadId)
      .reverse()
      .find((m) => m.role === 'user' && m.kind === 'reply' && m.sessionId === sessionId);
    if (!reply || reply.delivered) return;
    ThreadStore.patchMessage(threadId, reply.id, { delivered: true });
  }

  /**
   * 用户发出一条排队指令：写进队列（AI 之后取走）+ 在聊天里记一个气泡。
   * images 是已经存在这个对话目录里的图片（先上传、再引用）。
   */
  queueInstruction(p: { threadId: string; text: string; images?: StoredImage[] | undefined }): PendingInstruction {
    const images = (p.images ?? []).flatMap((s) => {
      const abs = ThreadStore.filePath(p.threadId, s.file);
      return abs ? [{ ...s, path: abs }] : [];
    });
    const inst = PendingInstructionStore.add(p.text, { threadId: p.threadId, images });
    this.recordQueued({
      threadId: p.threadId,
      text: inst.content,
      pendingId: inst.id,
      images: images.map(({ path: _path, ...stored }) => stored),
    });
    return inst;
  }

  /** AI 工作中（或会话已结束）时，用户排队了一条指令 */
  recordQueued(p: { threadId: string; text: string; pendingId: string; images?: StoredImage[] | undefined }): void {
    const thread = ThreadStore.get(p.threadId);
    if (!thread) return;
    const msg = ThreadStore.append(p.threadId, {
      role: 'user',
      kind: 'queued',
      text: p.text,
      images: p.images?.length ? p.images : undefined,
      pendingId: p.pendingId,
      delivered: false,
    });
    this.pushMessage(p.threadId, msg);
    if (thread.status === 'ended') {
      this.pushThread(ThreadStore.update(p.threadId, { status: 'working', statusSince: Date.now() }));
    } else {
      this.pushThread(ThreadStore.get(p.threadId));
    }
  }

  /**
   * AI 取走了排队指令：把对应气泡标记为“已送达”。
   * 幂等：已经标记过的气泡不会再提示，所以多个进程（或钩子 + 工具）重复通知也不会刷出重复的提示。
   */
  recordConsumed(items: readonly PendingInstruction[]): void {
    const byThread = new Map<string, PendingInstruction[]>();
    for (const it of items) {
      if (!it.threadId) continue;
      const arr = byThread.get(it.threadId) ?? [];
      arr.push(it);
      byThread.set(it.threadId, arr);
    }
    for (const [threadId, list] of byThread) {
      if (!ThreadStore.get(threadId)) continue;
      const ids = new Set(list.map((i) => i.id));
      let newlyDelivered = 0;
      for (const m of ThreadStore.messages(threadId)) {
        if (m.pendingId && ids.has(m.pendingId) && !m.delivered && !m.withdrawn) {
          const patched = ThreadStore.patchMessage(threadId, m.id, { delivered: true });
          if (patched) {
            this.pushUpdate(threadId, patched);
            newlyDelivered++;
          }
        }
      }
      if (!newlyDelivered) continue;
      const notice = ThreadStore.append(threadId, {
        role: 'system',
        kind: 'notice',
        text: `AI 已取走 ${newlyDelivered} 条排队指令`,
      });
      this.pushMessage(threadId, notice);
      this.pushThread(ThreadStore.update(threadId, { status: 'working', statusSince: Date.now() }));
    }
  }

  /** 用户在 AI 取走之前撤回了排队指令：气泡标记为“已撤回”。返回是否成功标记 */
  recordWithdrawn(p: { threadId: string; pendingId: string }): boolean {
    if (!ThreadStore.get(p.threadId)) return false;
    const msg = ThreadStore.messages(p.threadId).find((m) => m.pendingId === p.pendingId);
    if (!msg || msg.delivered || msg.withdrawn) return false;
    const patched = ThreadStore.patchMessage(p.threadId, msg.id, { withdrawn: true });
    if (!patched) return false;
    this.pushUpdate(p.threadId, patched);
    return true;
  }

  /** 会话超时：普通情况记为“自动待机”（同一条气泡累加次数），熔断则结束线程 */
  recordTimeout(p: { threadId: string; fused: boolean; idleMinutes: number }): void {
    if (!ThreadStore.get(p.threadId)) return;

    if (p.fused) {
      const msg = ThreadStore.append(p.threadId, {
        role: 'system',
        kind: 'notice',
        text: `已长时间无人响应（约 ${p.idleMinutes} 分钟），已通知 AI 结束本次对话。`,
      });
      this.pushMessage(p.threadId, msg);
      this.pushThread(
        ThreadStore.update(p.threadId, { status: 'ended', statusSince: Date.now(), waitingSessionId: undefined })
      );
      return;
    }

    const last = ThreadStore.lastMessage(p.threadId);
    if (last?.kind === 'standby') {
      const count = (last.count ?? 1) + 1;
      const patched = ThreadStore.patchMessage(p.threadId, last.id, {
        text: this.standbyText(count, p.idleMinutes),
        count,
        ts: Date.now(),
      });
      if (patched) this.pushUpdate(p.threadId, patched);
    } else {
      const msg = ThreadStore.append(p.threadId, {
        role: 'system',
        kind: 'standby',
        text: this.standbyText(1, p.idleMinutes),
        count: 1,
      });
      this.pushMessage(p.threadId, msg);
    }
    this.pushThread(
      ThreadStore.update(p.threadId, { status: 'working', statusSince: Date.now(), waitingSessionId: undefined })
    );
  }

  private standbyText(count: number, idleMinutes: number): string {
    return `你暂未回复，AI 已自动待机（第 ${count} 次，累计约 ${idleMinutes} 分钟）`;
  }

  /** AI 已拿到指令（例如续等时直接带走排队指令） */
  markWorking(threadId: string): void {
    if (!ThreadStore.get(threadId)) return;
    this.pushThread(
      ThreadStore.update(threadId, { status: 'working', statusSince: Date.now(), waitingSessionId: undefined })
    );
  }

  removeThread(threadId: string): boolean {
    const ok = ThreadStore.remove(threadId);
    if (ok) this.emit('hub:thread_removed', { id: threadId });
    return ok;
  }
}
