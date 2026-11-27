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

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { ImageData } from '../../types/index.js';
import { logger } from '../../utils/logger.js';
import { getDataDir } from '../../utils/data-dir.js';
import { Liveness } from './liveness.js';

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

export type NewMessage = Omit<ThreadMessage, 'id' | 'ts'> & { id?: string; ts?: number };

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const FILE_RE = /^[A-Za-z0-9_-]+\.[a-z0-9]{2,5}$/;
const MAX_MESSAGES_PER_LOAD = 500;

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

function baseDir(): string {
  return path.join(getDataDir(), 'threads');
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const indexPath = (): string => path.join(baseDir(), 'index.json');
const messagesPath = (id: string): string => path.join(baseDir(), `${id}.jsonl`);
const filesDir = (id: string): string => path.join(baseDir(), `${id}.files`);

function writeAtomic(fp: string, content: string): void {
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}

function readIndex(): ThreadMeta[] {
  try {
    const fp = indexPath();
    if (!fs.existsSync(fp)) return [];
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as ThreadMeta[]) : [];
  } catch (e) {
    logger.warn(`ThreadStore.readIndex failed: ${(e as Error).message}`);
    return [];
  }
}

function writeIndex(list: ThreadMeta[]): void {
  ensureDir(baseDir());
  writeAtomic(indexPath(), JSON.stringify(list, null, 2));
}

/** 取第一行有意义的文字，去掉 Markdown 符号，用于列表预览 */
export function makePreview(text: string): string {
  const line =
    (text || '')
      .split('\n')
      .map((s) => s.trim())
      .find((s) => s && !s.startsWith('```')) ?? '';
  return line
    .replace(/^(?:[#>*-]+\s*|\d+[.)]\s+)+/, '')
    .replace(/[*_`~]/g, '')
    .slice(0, 80);
}

/** 没有 AI 传入标题时，用第一条汇报的首行当标题 */
export function deriveTitle(text: string): string {
  return makePreview(text).slice(0, 30) || '新对话';
}

export const ThreadStore = {
  list(): ThreadMeta[] {
    return readIndex().sort((a, b) => b.updatedAt - a.updatedAt);
  },

  get(id: string): ThreadMeta | undefined {
    if (!ID_RE.test(id)) return undefined;
    return readIndex().find((t) => t.id === id);
  },

  /**
   * 按 AI 传的标题找线程（同时也认显示标题）。
   * unclaimedOnly：只找还没绑定 Cursor 对话 ID 的老线程，用来把它“认领”给第一个带对话 ID 的汇报。
   */
  findByTitle(title: string, opts: { unclaimedOnly?: boolean } = {}): ThreadMeta | undefined {
    const key = title.trim().toLowerCase();
    if (!key) return undefined;
    return readIndex().find(
      (t) =>
        (!opts.unclaimedOnly || !t.conversationId) &&
        ((t.aiTitle ?? '').trim().toLowerCase() === key || t.title.trim().toLowerCase() === key)
    );
  },

  findByConversation(conversationId: string): ThreadMeta | undefined {
    if (!conversationId) return undefined;
    return readIndex().find((t) => t.conversationId === conversationId);
  },

  /** 没有标题时：同一个 MCP 进程的汇报归到同一个“自动命名”线程 */
  findByProcessKey(processKey: string): ThreadMeta | undefined {
    return readIndex().find((t) => t.titleSource === 'auto' && t.processKey === processKey);
  },

  create(input: {
    title: string;
    titleSource: 'cursor' | 'ai' | 'auto';
    aiTitle?: string | undefined;
    conversationId?: string | undefined;
    processKey?: string | undefined;
  }): ThreadMeta {
    const now = Date.now();
    const meta: ThreadMeta = {
      id: `t_${now.toString(36)}_${randomUUID().slice(0, 6)}`,
      title: input.title.slice(0, 60),
      titleSource: input.titleSource,
      aiTitle: input.aiTitle,
      conversationId: input.conversationId,
      processKey: input.processKey,
      createdAt: now,
      updatedAt: now,
      status: 'working',
      statusSince: now,
      preview: '',
      messageCount: 0,
      lastAiAt: 0,
    };
    const list = readIndex();
    list.push(meta);
    writeIndex(list);
    return meta;
  },

  update(id: string, patch: Partial<ThreadMeta>): ThreadMeta | undefined {
    const list = readIndex();
    const i = list.findIndex((t) => t.id === id);
    if (i < 0) return undefined;
    const next: ThreadMeta = { ...list[i]!, ...patch };
    list[i] = next;
    writeIndex(list);
    return next;
  },

  append(id: string, input: NewMessage): ThreadMessage {
    const msg: ThreadMessage = { ...input, id: input.id ?? randomUUID(), ts: input.ts ?? Date.now() };
    ensureDir(baseDir());
    fs.appendFileSync(messagesPath(id), JSON.stringify(msg) + '\n', 'utf8');

    const meta = this.get(id);
    if (meta) {
      const patch: Partial<ThreadMeta> = { updatedAt: msg.ts, messageCount: meta.messageCount + 1 };
      if (msg.role !== 'system') {
        patch.preview = makePreview(msg.text) || (msg.images?.length ? '[图片]' : meta.preview);
      }
      if (msg.role === 'ai' && msg.kind === 'report') patch.lastAiAt = msg.ts;
      this.update(id, patch);
    }
    return msg;
  },

  messages(id: string, limit: number = MAX_MESSAGES_PER_LOAD): ThreadMessage[] {
    if (!ID_RE.test(id)) return [];
    try {
      const fp = messagesPath(id);
      if (!fs.existsSync(fp)) return [];
      const out: ThreadMessage[] = [];
      for (const line of fs.readFileSync(fp, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as ThreadMessage);
        } catch {
          // 跳过损坏行
        }
      }
      return out.slice(-limit);
    } catch (e) {
      logger.warn(`ThreadStore.messages failed: ${(e as Error).message}`);
      return [];
    }
  },

  lastMessage(id: string): ThreadMessage | undefined {
    return this.messages(id, 1)[0];
  },

  patchMessage(id: string, msgId: string, patch: Partial<ThreadMessage>): ThreadMessage | undefined {
    const all = this.messages(id, Number.MAX_SAFE_INTEGER);
    let hit: ThreadMessage | undefined;
    const next = all.map((m) => {
      if (m.id !== msgId) return m;
      hit = { ...m, ...patch };
      return hit;
    });
    if (!hit) return undefined;
    writeAtomic(messagesPath(id), next.map((m) => JSON.stringify(m)).join('\n') + '\n');
    return hit;
  },

  /** 把用户上传的图片（data URL）写成文件，返回可存进消息里的元信息 */
  saveImages(id: string, msgId: string, images: ImageData[]): StoredImage[] {
    const dir = filesDir(id);
    ensureDir(dir);
    const out: StoredImage[] = [];
    images.forEach((img, i) => {
      try {
        const m = /^data:([^;]+);base64,(.*)$/s.exec(img.data || '');
        const mime = m?.[1] || img.type || 'image/jpeg';
        const b64 = m ? m[2]! : img.data;
        const ext = EXT_BY_MIME[mime] || 'jpg';
        const file = `${msgId}-${i}.${ext}`;
        const buf = Buffer.from(b64, 'base64');
        fs.writeFileSync(path.join(dir, file), buf);
        out.push({ name: img.name || file, type: mime, size: buf.length, file });
      } catch (e) {
        logger.warn(`ThreadStore.saveImages failed: ${(e as Error).message}`);
      }
    });
    return out;
  },

  /** 页面引用一张已上传的图片（只给了文件名）：确认它真的在这个对话目录里、确实是图片，补全元信息 */
  describeFile(id: string, file: string, name?: string): StoredImage | null {
    const fp = ThreadStore.filePath(id, file);
    if (!fp) return null;
    const type = MIME_BY_EXT[path.extname(file).slice(1).toLowerCase()];
    if (!type) return null;
    return { name: (name || file).slice(0, 100), type, size: fs.statSync(fp).size, file };
  },

  /** 校验后返回图片文件的绝对路径（防目录穿越） */
  filePath(id: string, file: string): string | null {
    if (!ID_RE.test(id) || !FILE_RE.test(file)) return null;
    const fp = path.join(filesDir(id), file);
    return fs.existsSync(fp) ? fp : null;
  },

  remove(id: string): boolean {
    if (!ID_RE.test(id)) return false;
    const list = readIndex();
    const next = list.filter((t) => t.id !== id);
    if (next.length === list.length) return false;
    writeIndex(next);
    fs.rmSync(messagesPath(id), { force: true });
    fs.rmSync(filesDir(id), { recursive: true, force: true });
    Liveness.clear(id);
    return true;
  },
};

/** 对外（HTTP / Socket）暴露的消息格式：图片带上可访问的 url */
export function publicMessage(threadId: string, m: ThreadMessage): Record<string, unknown> {
  return {
    ...m,
    images: m.images?.map((img) => ({
      name: img.name,
      type: img.type,
      size: img.size,
      file: img.file, // 撤回后回到输入框 / 排队区、重新发出时用它引用同一个文件
      url: `/api/threads/${threadId}/files/${img.file}`,
    })),
  };
}
