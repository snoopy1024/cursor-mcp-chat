/**
 * MCP 工具背后的「反馈后端」：collect_feedback / wait_feedback / poll_feedback / check_pending_instructions
 * 真正干活的地方。
 *
 *   DaemonBackend（daemon/daemon-backend.ts）  默认：转发给后台服务，本进程不监听任何端口
 *   LocalBackend（本文件）                       网页服务就跑在本进程里（HTTP 传输模式、测试）
 */
/** 网页服务在本进程里：直接调用它 */
export class LocalBackend {
    load;
    constructor(load) {
        this.load = load;
    }
    web;
    get port() {
        return this.web?.isRunning() ? this.web.getPort() : undefined;
    }
    async running() {
        this.web ??= await this.load();
        if (!this.web.isRunning())
            await this.web.start();
        return this.web;
    }
    async createSession(workSummary, timeoutSeconds, opts = {}) {
        const web = await this.running();
        return web.createFeedbackSession(workSummary, timeoutSeconds, {
            ...(opts.title ? { title: opts.title } : {}),
            ...(opts.conversationId ? { conversationId: opts.conversationId } : {}),
            ...(opts.chatName ? { chatName: opts.chatName } : {})
        });
    }
    async waitForFeedback(sessionId, waitSeconds, signal) {
        return (await this.running()).waitForFeedback(sessionId, waitSeconds, signal);
    }
    async pollFeedback(sessionId) {
        const web = await this.running();
        web.touchSessionAlive(sessionId);
        return web.pollFeedback(sessionId);
    }
    async takePendingInstructions(title) {
        this.web ??= await this.load();
        return this.web.takePendingInstructions(title);
    }
    async markReplyDelivered(sessionId) {
        this.web?.markReplyDelivered(sessionId);
    }
}
