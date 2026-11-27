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
import { logger } from '../../utils/logger.js';
import { getDataDir } from '../../utils/data-dir.js';
import { Liveness } from './liveness.js';
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const FILE_RE = /^[A-Za-z0-9_-]+\.[a-z0-9]{2,5}$/;
const MAX_MESSAGES_PER_LOAD = 500;
const EXT_BY_MIME = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
};
const MIME_BY_EXT = {
    jpg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
};
function baseDir() {
    return path.join(getDataDir(), 'threads');
}
function ensureDir(dir) {
    if (!fs.existsSync(dir))
        fs.mkdirSync(dir, { recursive: true });
}
const indexPath = () => path.join(baseDir(), 'index.json');
const messagesPath = (id) => path.join(baseDir(), `${id}.jsonl`);
const filesDir = (id) => path.join(baseDir(), `${id}.files`);
function writeAtomic(fp, content) {
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, fp);
}
function readIndex() {
    try {
        const fp = indexPath();
        if (!fs.existsSync(fp))
            return [];
        const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    }
    catch (e) {
        logger.warn(`ThreadStore.readIndex failed: ${e.message}`);
        return [];
    }
}
function writeIndex(list) {
    ensureDir(baseDir());
    writeAtomic(indexPath(), JSON.stringify(list, null, 2));
}
/** 取第一行有意义的文字，去掉 Markdown 符号，用于列表预览 */
export function makePreview(text) {
    const line = (text || '')
        .split('\n')
        .map((s) => s.trim())
        .find((s) => s && !s.startsWith('```')) ?? '';
    return line
        .replace(/^(?:[#>*-]+\s*|\d+[.)]\s+)+/, '')
        .replace(/[*_`~]/g, '')
        .slice(0, 80);
}
/** 没有 AI 传入标题时，用第一条汇报的首行当标题 */
export function deriveTitle(text) {
    return makePreview(text).slice(0, 30) || '新对话';
}
export const ThreadStore = {
    list() {
        return readIndex().sort((a, b) => b.updatedAt - a.updatedAt);
    },
    get(id) {
        if (!ID_RE.test(id))
            return undefined;
        return readIndex().find((t) => t.id === id);
    },
    /**
     * 按 AI 传的标题找线程（同时也认显示标题）。
     * unclaimedOnly：只找还没绑定 Cursor 对话 ID 的老线程，用来把它“认领”给第一个带对话 ID 的汇报。
     */
    findByTitle(title, opts = {}) {
        const key = title.trim().toLowerCase();
        if (!key)
            return undefined;
        return readIndex().find((t) => (!opts.unclaimedOnly || !t.conversationId) &&
            ((t.aiTitle ?? '').trim().toLowerCase() === key || t.title.trim().toLowerCase() === key));
    },
    findByConversation(conversationId) {
        if (!conversationId)
            return undefined;
        return readIndex().find((t) => t.conversationId === conversationId);
    },
    /** 没有标题时：同一个 MCP 进程的汇报归到同一个“自动命名”线程 */
    findByProcessKey(processKey) {
        return readIndex().find((t) => t.titleSource === 'auto' && t.processKey === processKey);
    },
    create(input) {
        const now = Date.now();
        const meta = {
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
    update(id, patch) {
        const list = readIndex();
        const i = list.findIndex((t) => t.id === id);
        if (i < 0)
            return undefined;
        const next = { ...list[i], ...patch };
        list[i] = next;
        writeIndex(list);
        return next;
    },
    append(id, input) {
        const msg = { ...input, id: input.id ?? randomUUID(), ts: input.ts ?? Date.now() };
        ensureDir(baseDir());
        fs.appendFileSync(messagesPath(id), JSON.stringify(msg) + '\n', 'utf8');
        const meta = this.get(id);
        if (meta) {
            const patch = { updatedAt: msg.ts, messageCount: meta.messageCount + 1 };
            if (msg.role !== 'system') {
                patch.preview = makePreview(msg.text) || (msg.images?.length ? '[图片]' : meta.preview);
            }
            if (msg.role === 'ai' && msg.kind === 'report')
                patch.lastAiAt = msg.ts;
            this.update(id, patch);
        }
        return msg;
    },
    messages(id, limit = MAX_MESSAGES_PER_LOAD) {
        if (!ID_RE.test(id))
            return [];
        try {
            const fp = messagesPath(id);
            if (!fs.existsSync(fp))
                return [];
            const out = [];
            for (const line of fs.readFileSync(fp, 'utf8').split('\n')) {
                if (!line.trim())
                    continue;
                try {
                    out.push(JSON.parse(line));
                }
                catch {
                    // 跳过损坏行
                }
            }
            return out.slice(-limit);
        }
        catch (e) {
            logger.warn(`ThreadStore.messages failed: ${e.message}`);
            return [];
        }
    },
    lastMessage(id) {
        return this.messages(id, 1)[0];
    },
    patchMessage(id, msgId, patch) {
        const all = this.messages(id, Number.MAX_SAFE_INTEGER);
        let hit;
        const next = all.map((m) => {
            if (m.id !== msgId)
                return m;
            hit = { ...m, ...patch };
            return hit;
        });
        if (!hit)
            return undefined;
        writeAtomic(messagesPath(id), next.map((m) => JSON.stringify(m)).join('\n') + '\n');
        return hit;
    },
    /** 把用户上传的图片（data URL）写成文件，返回可存进消息里的元信息 */
    saveImages(id, msgId, images) {
        const dir = filesDir(id);
        ensureDir(dir);
        const out = [];
        images.forEach((img, i) => {
            try {
                const m = /^data:([^;]+);base64,(.*)$/s.exec(img.data || '');
                const mime = m?.[1] || img.type || 'image/jpeg';
                const b64 = m ? m[2] : img.data;
                const ext = EXT_BY_MIME[mime] || 'jpg';
                const file = `${msgId}-${i}.${ext}`;
                const buf = Buffer.from(b64, 'base64');
                fs.writeFileSync(path.join(dir, file), buf);
                out.push({ name: img.name || file, type: mime, size: buf.length, file });
            }
            catch (e) {
                logger.warn(`ThreadStore.saveImages failed: ${e.message}`);
            }
        });
        return out;
    },
    /** 页面引用一张已上传的图片（只给了文件名）：确认它真的在这个对话目录里、确实是图片，补全元信息 */
    describeFile(id, file, name) {
        const fp = ThreadStore.filePath(id, file);
        if (!fp)
            return null;
        const type = MIME_BY_EXT[path.extname(file).slice(1).toLowerCase()];
        if (!type)
            return null;
        return { name: (name || file).slice(0, 100), type, size: fs.statSync(fp).size, file };
    },
    /** 校验后返回图片文件的绝对路径（防目录穿越） */
    filePath(id, file) {
        if (!ID_RE.test(id) || !FILE_RE.test(file))
            return null;
        const fp = path.join(filesDir(id), file);
        return fs.existsSync(fp) ? fp : null;
    },
    remove(id) {
        if (!ID_RE.test(id))
            return false;
        const list = readIndex();
        const next = list.filter((t) => t.id !== id);
        if (next.length === list.length)
            return false;
        writeIndex(next);
        fs.rmSync(messagesPath(id), { force: true });
        fs.rmSync(filesDir(id), { recursive: true, force: true });
        Liveness.clear(id);
        return true;
    },
};
/** 对外（HTTP / Socket）暴露的消息格式：图片带上可访问的 url */
export function publicMessage(threadId, m) {
    return {
        ...m,
        images: m.images?.map((img) => ({
            name: img.name,
            type: img.type,
            size: img.size,
            file: img.file, // 撤回后放回待发送区、重新发出时用它引用同一个文件
            url: `/api/threads/${threadId}/files/${img.file}`,
        })),
    };
}
//# sourceMappingURL=thread-store.js.map