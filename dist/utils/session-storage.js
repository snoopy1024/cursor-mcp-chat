/**
 * 会话存储管理器
 * 提供内存存储和可选的持久化存储
 */
import { logger } from './logger.js';
export class SessionStorage {
    cleanupIntervalMs;
    sessions = new Map();
    cleanupInterval = null;
    constructor(cleanupIntervalMs = 60000) {
        this.cleanupIntervalMs = cleanupIntervalMs;
        this.startCleanupTimer();
    }
    /**
     * 创建会话
     */
    createSession(sessionId, data) {
        this.sessions.set(sessionId, data);
        logger.debug(`会话已创建: ${sessionId}`);
    }
    /**
     * 获取会话
     *
     * 异步反馈模式下，完成/超时结果需要保留一段时间供 poll 查询，
     * 因此这里不再因为 deadline 到达就立即删除会话。
     */
    getSession(sessionId) {
        return this.sessions.get(sessionId);
    }
    /**
     * 唤醒等待该会话状态变化的短等待调用
     */
    notifyWaiters(sessionId) {
        const session = this.sessions.get(sessionId);
        if (!session?.waiters?.length)
            return;
        const waiters = session.waiters.slice();
        session.waiters.length = 0;
        for (const waiter of waiters) {
            try {
                waiter();
            }
            catch (error) {
                logger.warn(`唤醒会话等待者失败: ${sessionId}`, error);
            }
        }
    }
    /**
     * 更新会话
     */
    updateSession(sessionId, updates) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            return false;
        }
        Object.assign(session, updates);
        this.sessions.set(sessionId, session);
        logger.debug(`会话已更新: ${sessionId}`);
        return true;
    }
    /**
     * 获取所有活跃会话
     */
    getAllSessions() {
        return new Map(this.sessions);
    }
    /**
     * 获取活跃会话数量
     */
    getSessionCount() {
        return this.sessions.size;
    }
    /**
     * 清理已经完成的结果。会话的精确超时由 WebServer 定时器负责，这里不管进行中的会话。
     */
    cleanupExpiredSessions() {
        const now = Date.now();
        let cleanedCount = 0;
        for (const [sessionId, session] of this.sessions) {
            if (session.resultExpiresAt && now >= session.resultExpiresAt) {
                this.sessions.delete(sessionId);
                cleanedCount++;
            }
        }
        if (cleanedCount > 0) {
            logger.info(`清理了 ${cleanedCount} 个过期会话`);
        }
        return cleanedCount;
    }
    /**
     * 启动清理定时器
     */
    startCleanupTimer() {
        this.cleanupInterval = setInterval(() => {
            this.cleanupExpiredSessions();
        }, this.cleanupIntervalMs);
    }
    /**
     * 停止清理定时器
     */
    stopCleanupTimer() {
        if (this.cleanupInterval) {
            clearInterval(this.cleanupInterval);
            this.cleanupInterval = null;
        }
    }
    /**
     * 清理所有会话
     */
    clear() {
        // 通知所有会话关闭
        for (const session of this.sessions.values()) {
            if (session.waiters?.length) {
                const waiters = session.waiters.slice();
                session.waiters.length = 0;
                for (const waiter of waiters) {
                    try {
                        waiter();
                    }
                    catch (_) { /* ignore shutdown waiter errors */ }
                }
            }
        }
        this.sessions.clear();
        logger.info('所有会话已清理');
    }
}
