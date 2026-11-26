/**
 * 聊天页使用的对话线程 REST 接口
 */
import { ThreadStore, publicMessage } from '../hub/thread-store.js';
import { PendingInstructionStore } from '../../utils/pending-instruction-store.js';
import { logger } from '../../utils/logger.js';
export function registerThreadRoutes(app, hub, onHumanActivity) {
    app.get('/api/threads', (_req, res) => {
        res.json({ success: true, threads: ThreadStore.list() });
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
    // AI 工作中（没有等待中的会话）时，用户把指令排进队列，AI 下次 check_pending_instructions 时取走
    app.post('/api/threads/:id/queue', (req, res) => {
        const id = req.params.id;
        const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
        if (!ThreadStore.get(id)) {
            res.status(404).json({ success: false, error: '对话不存在' });
            return;
        }
        if (!text) {
            res.status(400).json({ success: false, error: '内容不能为空' });
            return;
        }
        try {
            const inst = PendingInstructionStore.add(text, { threadId: id });
            hub.recordQueued({ threadId: id, text: inst.content, pendingId: inst.id });
            onHumanActivity();
            res.json({ success: true, id: inst.id });
        }
        catch (e) {
            logger.warn(`排队指令失败: ${e.message}`);
            res.status(500).json({ success: false, error: e.message });
        }
    });
}
//# sourceMappingURL=threads.js.map