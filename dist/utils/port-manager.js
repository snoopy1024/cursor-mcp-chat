/**
 * cursor-mcp-chat - 端口管理工具
 */
import { createServer } from 'net';
import http from 'http';
import { APP_NAME, DEFAULT_WEB_PORT, MCPError } from '../types/index.js';
import { logger } from './logger.js';
import { processManager } from './process-manager.js';
/**
 * 端口管理器
 */
export class PortManager {
    bindHost;
    PORT_RANGE_START = DEFAULT_WEB_PORT;
    PORT_RANGE_END = DEFAULT_WEB_PORT + 19;
    MAX_RETRIES = 20;
    /** @param bindHost 服务实际要监听的地址（默认只听本机），探测端口时也用同一个地址 */
    constructor(bindHost = '127.0.0.1') {
        this.bindHost = bindHost;
    }
    /**
     * 检查端口是否可用（增强版本）
     */
    async isPortAvailable(port) {
        // 服务只听 127.0.0.1，别的程序可能占着同端口的“所有地址”（0.0.0.0）：两个地址都探一遍，哪边被占都算不可用
        // （macOS 上，只探其中一个会漏掉另一种占用）
        if (!(await this.probe(port, this.bindHost)))
            return false;
        return this.bindHost === '0.0.0.0' ? true : this.probe(port, undefined);
    }
    /** 试着在 host（不传 = 所有地址）上监听一下这个端口，监听得上就是空的 */
    probe(port, host) {
        return new Promise((resolve) => {
            const server = createServer();
            let resolved = false;
            // 设置超时，避免长时间等待
            const timeout = setTimeout(() => {
                if (!resolved) {
                    resolved = true;
                    server.close(() => {
                        resolve(false);
                    });
                }
            }, 1000);
            const onListening = () => {
                if (!resolved) {
                    resolved = true;
                    clearTimeout(timeout);
                    // 端口可用，立即关闭测试服务器
                    server.close(() => {
                        resolve(true);
                    });
                }
            };
            server.on('error', () => {
                if (!resolved) {
                    resolved = true;
                    clearTimeout(timeout);
                    // 端口不可用
                    resolve(false);
                }
            });
            if (host)
                server.listen(port, host, onListening);
            else
                server.listen(port, onListening);
        });
    }
    /**
     * 深度检查端口是否真正可用（包括进程检测）
     */
    async isPortTrulyAvailable(port) {
        // 首先进行基础检查
        const basicCheck = await this.isPortAvailable(port);
        if (!basicCheck) {
            return false;
        }
        // 检查是否有进程占用该端口
        const processInfo = await processManager.getPortProcess(port);
        if (processInfo) {
            logger.debug(`端口 ${port} 被进程占用:`, processInfo);
            return false;
        }
        return true;
    }
    /**
     * 智能端口冲突解决
     */
    async resolvePortConflict(port) {
        logger.info(`开始解决端口 ${port} 的冲突`);
        // 1. 检查端口是否可用
        if (await this.isPortAvailable(port)) {
            logger.info(`端口 ${port} 可用，直接使用`);
            return port;
        }
        // 2. 获取占用进程信息
        const processInfo = await processManager.getPortProcess(port);
        if (!processInfo) {
            // 端口被占用但找不到进程，等待释放
            logger.info(`端口 ${port} 被占用但找不到进程，等待释放...`);
            if (await processManager.waitForPortRelease(port, 5000)) {
                logger.info(`端口 ${port} 已自动释放`);
                return port;
            }
            logger.warn(`端口 ${port} 释放超时，寻找其他端口`);
            return await this.findAlternativePort(port);
        }
        // 3. 检查是否是自己的进程
        if (processManager.isOwnProcess(processInfo)) {
            // 对方还在正常响应 = 这是另一个 Cursor 窗口里正在干活的实例，绝不能杀（杀了它正在等的对话就断了）
            if (await this.isLiveInstance(port)) {
                logger.info(`端口 ${port} 上是另一个正在运行的实例（多半是另一个 Cursor 窗口），不终止它，改用其他端口`);
                return await this.findAlternativePort(port);
            }
            logger.info(`发现自己的僵尸进程，尝试清理: PID ${processInfo.pid}`);
            if (await processManager.forceReleasePort(port)) {
                logger.info(`成功清理僵尸进程，端口 ${port} 已释放`);
                return port;
            }
            else {
                logger.error(`无法清理僵尸进程，寻找其他端口`);
                return await this.findAlternativePort(port);
            }
        }
        // 4. 检查是否是安全进程
        if (processManager.isSafeToKill(processInfo)) {
            logger.warn(`尝试终止安全进程: ${processInfo.name} (PID: ${processInfo.pid})`);
            if (await processManager.forceReleasePort(port)) {
                logger.info(`成功终止进程，端口 ${port} 已释放`);
                return port;
            }
            else {
                logger.error(`无法终止进程，寻找其他端口`);
                return await this.findAlternativePort(port);
            }
        }
        // 5. 无法清理，寻找其他端口
        logger.warn(`无法清理端口 ${port} (进程: ${processInfo.name})，寻找其他可用端口`);
        return await this.findAlternativePort(port);
    }
    /**
     * 这个端口上是不是一个正在正常响应的本应用实例（GET /api/version 返回 app = APP_NAME）。
     * 只有答不上来的才算僵尸，才轮得到清理。
     */
    isLiveInstance(port, timeoutMs = 1500) {
        return new Promise((resolve) => {
            const req = http.get({ host: '127.0.0.1', port, path: '/api/version', timeout: timeoutMs }, (res) => {
                let body = '';
                res.setEncoding('utf8');
                res.on('data', (chunk) => { body += chunk; if (body.length > 4096)
                    req.destroy(); });
                res.on('end', () => {
                    try {
                        const info = JSON.parse(body);
                        // 升级前的旧版没有 app 字段，只回 { version, timestamp }：同样认作活着的自己，免得新旧版本同时开着时新的把旧的杀了
                        const isLegacy = info?.app === undefined && typeof info?.version === 'string' && typeof info?.timestamp === 'string';
                        resolve(info?.app === APP_NAME || isLegacy);
                    }
                    catch {
                        resolve(false);
                    }
                });
                res.on('error', () => resolve(false));
            });
            req.on('timeout', () => { req.destroy(); resolve(false); });
            req.on('error', () => resolve(false));
        });
    }
    /**
     * 寻找替代端口
     */
    async findAlternativePort(preferredPort) {
        logger.info(`寻找端口 ${preferredPort} 的替代方案`);
        // 尝试相近的端口
        const nearbyPorts = [
            preferredPort + 1,
            preferredPort + 2,
            preferredPort + 3,
            preferredPort - 1,
            preferredPort - 2,
            preferredPort - 3
        ].filter(p => p > 1024 && p < 65535);
        for (const port of nearbyPorts) {
            if (await this.isPortAvailable(port)) {
                logger.info(`找到相近的可用端口: ${port}`);
                return port;
            }
        }
        // 在端口范围内查找
        return await this.findAvailablePort();
    }
    /**
     * 查找可用端口（传统方法）
     */
    async findAvailablePort(preferredPort) {
        // 如果指定了首选端口，先尝试该端口
        if (preferredPort) {
            logger.debug(`检查首选端口: ${preferredPort}`);
            const available = await this.isPortAvailable(preferredPort);
            if (available) {
                logger.info(`使用首选端口: ${preferredPort}`);
                return preferredPort;
            }
            else {
                logger.warn(`首选端口 ${preferredPort} 不可用，寻找其他端口...`);
            }
        }
        // 在端口范围内查找可用端口
        for (let port = this.PORT_RANGE_START; port <= this.PORT_RANGE_END; port++) {
            logger.debug(`检查端口: ${port}`);
            if (await this.isPortAvailable(port)) {
                logger.info(`找到可用端口: ${port}`);
                return port;
            }
        }
        // 如果范围内没有可用端口，随机尝试
        for (let i = 0; i < this.MAX_RETRIES; i++) {
            const randomPort = Math.floor(Math.random() * (65535 - 1024) + 1024);
            logger.debug(`尝试随机端口: ${randomPort}`);
            if (await this.isPortAvailable(randomPort)) {
                logger.info(`找到随机可用端口: ${randomPort}`);
                return randomPort;
            }
        }
        throw new MCPError('No available ports found', 'NO_AVAILABLE_PORTS', {
            preferredPort,
            rangeStart: this.PORT_RANGE_START,
            rangeEnd: this.PORT_RANGE_END,
            maxRetries: this.MAX_RETRIES
        });
    }
    /**
     * 强制使用指定端口
     */
    async forcePort(port, killProcess = false) {
        logger.info(`强制使用端口: ${port}`);
        // 检查端口是否可用
        const available = await this.isPortAvailable(port);
        if (available) {
            logger.info(`端口 ${port} 可用，直接使用`);
            return port;
        }
        if (!killProcess) {
            throw new MCPError(`Port ${port} is occupied and killProcess is disabled`, 'PORT_OCCUPIED', { port, killProcess });
        }
        // 尝试强制释放端口
        logger.warn(`端口 ${port} 被占用，尝试强制释放...`);
        const released = await processManager.forceReleasePort(port);
        if (!released) {
            throw new MCPError(`Failed to force release port ${port}`, 'PORT_FORCE_RELEASE_FAILED', { port });
        }
        // 再次检查端口是否可用
        const finalCheck = await this.isPortAvailable(port);
        if (!finalCheck) {
            throw new MCPError(`Port ${port} is still occupied after force release`, 'PORT_STILL_OCCUPIED', { port });
        }
        logger.info(`端口 ${port} 强制释放成功`);
        return port;
    }
    /**
     * 等待端口释放（增强版本）
     */
    async waitForPortRelease(port, timeoutMs = 10000) {
        const startTime = Date.now();
        logger.info(`等待端口 ${port} 释放，超时时间: ${timeoutMs}ms`);
        while (Date.now() - startTime < timeoutMs) {
            // 使用深度检查确保端口真正可用
            if (await this.isPortTrulyAvailable(port)) {
                logger.info(`端口 ${port} 已完全释放`);
                return;
            }
            // 等待200ms后重试（增加等待时间）
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        throw new MCPError(`Port ${port} was not released within ${timeoutMs}ms`, 'PORT_RELEASE_TIMEOUT', { port, timeoutMs });
    }
    /**
     * 清理指定端口（强制释放并等待）
     */
    async cleanupPort(port) {
        logger.info(`开始清理端口: ${port}`);
        // 检查端口是否被占用
        const processInfo = await processManager.getPortProcess(port);
        if (!processInfo) {
            logger.info(`端口 ${port} 未被占用，无需清理`);
            return;
        }
        logger.info(`发现占用端口 ${port} 的进程:`, {
            pid: processInfo.pid,
            name: processInfo.name,
            command: processInfo.command
        });
        // 检查是否是安全的进程
        if (!processManager.isSafeToKill(processInfo)) {
            logger.warn(`端口 ${port} 被不安全的进程占用，跳过清理: ${processInfo.name}`);
            return;
        }
        // 尝试终止进程
        logger.info(`尝试终止占用端口 ${port} 的进程: ${processInfo.pid}`);
        const killed = await processManager.killProcess(processInfo.pid, false);
        if (killed) {
            // 等待端口释放
            try {
                await this.waitForPortRelease(port, 5000);
                logger.info(`端口 ${port} 清理成功`);
            }
            catch (error) {
                logger.warn(`端口 ${port} 清理后仍未释放，可能需要更多时间`);
            }
        }
        else {
            logger.warn(`无法终止占用端口 ${port} 的进程: ${processInfo.pid}`);
        }
    }
}
