/**
 * 聊天页使用的对话线程 REST 接口
 */
import { randomUUID } from 'crypto';
import { ThreadStore, publicMessage } from '../hub/thread-store.js';
import { PendingInstructionStore } from '../../utils/pending-instruction-store.js';
import { MAX_IMAGES_PER_MESSAGE } from '../../utils/limits.js';
import { logger } from '../../utils/logger.js';
const fileUrl = (threadId, file) => `/api/threads/${threadId}/files/${file}`;
/** 页面传来的图片字段：只收字符串字段齐全的，size 缺失时按 base64 长度估算 */
function toImageData(raw) {
    const r = raw;
    if (!r || typeof r.name !== 'string' || typeof r.data !== 'string' || typeof r.type !== 'string')
        return null;
    const size = typeof r.size === 'number' && r.size > 0 ? r.size : Math.floor(r.data.length * 0.75);
    return { name: r.name, data: r.data, type: r.type, size };
}
export function registerThreadRoutes(app, hub, onHumanActivity, processImages, 
/** 排队指令存好之后：对话其实已经在等回复了就直接送过去（见 WebServer.deliverQueuedToWaiting） */
onQueued = () => undefined) {
    app.get('/api/threads', (_req, res) => {
        res.json({ success: true, threads: hub.list() });
    });
    // 改标题：只改显示的名字，之后不再跟着 Cursor 里的对话名变
    app.patch('/api/threads/:id', (req, res) => {
        const id = req.params.id;
        if (!ThreadStore.get(id)) {
            res.status(404).json({ success: false, error: '对话不存在' });
            return;
        }
        const title = typeof req.body?.title === 'string' ? req.body.title : '';
        const meta = hub.renameThread(id, title);
        if (!meta) {
            res.status(400).json({ success: false, error: '标题不能为空' });
            return;
        }
        res.json({ success: true, thread: hub.view(meta) });
    });
    app.get('/api/threads/:id/messages', (req, res) => {
        const id = req.params.id;
        if (!ThreadStore.get(id)) {
            res.status(404).json({ success: false, error: '对话不存在' });
            return;
        }
        res.json({ success: true, messages: ThreadStore.messages(id).map((m) => publicMessage(id, m)) });
    });
    app.get('/api/threads/:id/files/:file', (req, res) => {
        const fp = ThreadStore.filePath(req.params.id, req.params.file);
        if (!fp) {
            res.status(404).end();
            return;
        }
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
        res.sendFile(fp);
    });
    app.delete('/api/threads/:id', (req, res) => {
        const ok = hub.removeThread(req.params.id);
        res.status(ok ? 200 : 404).json({ success: ok, ...(ok ? {} : { error: '对话不存在' }) });
    });
    // 先上传图片：压缩/校验后存进对话目录，返回文件引用。
    // 待发送卡片、排队指令都只带这个引用（不在浏览器里存 base64，也不重复上传）
    app.post('/api/threads/:id/images', async (req, res) => {
        const id = req.params.id;
        if (!ThreadStore.get(id)) {
            res.status(404).json({ success: false, error: '对话不存在' });
            return;
        }
        const raw = Array.isArray(req.body?.images) ? req.body.images : [];
        if (!raw.length) {
            res.status(400).json({ success: false, error: '没有收到图片' });
            return;
        }
        if (raw.length > MAX_IMAGES_PER_MESSAGE) {
            res.status(400).json({ success: false, error: `一次最多 ${MAX_IMAGES_PER_MESSAGE} 张图片` });
            return;
        }
        const images = raw.map(toImageData);
        if (images.some((i) => !i)) {
            res.status(400).json({ success: false, error: '图片数据不完整' });
            return;
        }
        try {
            const processed = await processImages(images);
            const stored = ThreadStore.saveImages(id, `up-${randomUUID()}`, processed);
            res.json({ success: true, images: stored.map((s) => ({ ...s, url: fileUrl(id, s.file) })) });
        }
        catch (e) {
            res.status(400).json({ success: false, error: `图片处理失败：${e.message}` });
        }
    });
    // AI 工作中（没有等待中的会话）时，用户把指令发出去（可带已上传的图片，最多 6 张）。
    // AI 下一次调用工具后（Cursor 钩子）、或下次汇报 / check_pending_instructions 时取走
    app.post('/api/threads/:id/queue', (req, res) => {
        const id = req.params.id;
        const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
        const refs = Array.isArray(req.body?.images) ? req.body.images : [];
        if (!ThreadStore.get(id)) {
            res.status(404).json({ success: false, error: '对话不存在' });
            return;
        }
        if (refs.length > MAX_IMAGES_PER_MESSAGE) {
            res.status(400).json({ success: false, error: `最多 ${MAX_IMAGES_PER_MESSAGE} 张图片` });
            return;
        }
        const images = [];
        for (const ref of refs) {
            const r = ref;
            const stored = typeof r?.file === 'string' ? ThreadStore.describeFile(id, r.file, typeof r.name === 'string' ? r.name : undefined) : null;
            if (!stored) {
                res.status(400).json({ success: false, error: '有图片已失效，请重新添加' });
                return;
            }
            images.push(stored);
        }
        if (!text && !images.length) {
            res.status(400).json({ success: false, error: '内容不能为空' });
            return;
        }
        try {
            const inst = hub.queueInstruction({ threadId: id, text, images });
            onHumanActivity(id);
            try {
                onQueued(id);
            }
            catch (e) {
                logger.warn(`排队指令直送等待中的会话失败（指令已在队列里，不会丢）: ${e.message}`); // 指令已存好，别因此报失败
            }
            res.json({ success: true, id: inst.id });
        }
        catch (e) {
            logger.warn(`排队指令失败: ${e.message}`);
            res.status(500).json({ success: false, error: e.message });
        }
    });
    // 撤回一条还没被 AI 取走的指令：成功后把原文还给页面，回到输入框重新编辑（聊天里这条气泡随即消失）
    app.delete('/api/threads/:id/queue/:pendingId', (req, res) => {
        const { id, pendingId } = req.params;
        if (!ThreadStore.get(id)) {
            res.status(404).json({ success: false, error: '对话不存在' });
            return;
        }
        const msg = ThreadStore.messages(id).find((m) => m.pendingId === pendingId);
        if (!msg) {
            res.status(404).json({ success: false, error: '找不到这条指令' });
            return;
        }
        if (msg.delivered || msg.withdrawn) {
            res.status(409).json({ success: false, error: msg.withdrawn ? '这条指令已经撤回了' : 'AI 已取走，无法撤回' });
            return;
        }
        // 队列里已经没有它：说明刚好被 AI 取走了
        if (!PendingInstructionStore.cancel(pendingId)) {
            res.status(409).json({ success: false, error: 'AI 已取走，无法撤回' });
            return;
        }
        hub.recordWithdrawn({ threadId: id, pendingId });
        onHumanActivity(id);
        // 图片文件还在对话目录里：连同文字一起还给页面，回到输入框后可以直接重新发
        const images = publicMessage(id, msg)['images'] ?? [];
        res.json({ success: true, text: msg.text, images });
    });
}
