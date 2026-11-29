/**
 * cursor-mcp-chat - 端口检查
 *
 * 聊天页端口是固定的（默认 18053），只检查、不抢占：
 * 不会换端口，也不会去结束占着端口的进程（那可能是别的程序，或者别的窗口里正在干活的后台）。
 */
import { createServer } from 'net';
import { processManager } from './process-manager.js';
export class PortManager {
    bindHost;
    /** @param bindHost 服务实际要监听的地址（默认只听本机），探测端口时也用同一个地址 */
    constructor(bindHost = '127.0.0.1') {
        this.bindHost = bindHost;
    }
    /** 端口是不是空的 */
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
            let settled = false;
            const done = (free) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                if (free)
                    server.close(() => resolve(true));
                else
                    resolve(false);
            };
            const timer = setTimeout(() => {
                // 超时没分晓：按被占用处理，并把试探用的服务关掉
                if (settled)
                    return;
                settled = true;
                server.close(() => resolve(false));
            }, 1000);
            server.once('error', () => done(false));
            if (host)
                server.listen(port, host, () => done(true));
            else
                server.listen(port, () => done(true));
        });
    }
    /** 谁占着这个端口（给报错信息用）：查不到就说不知道 */
    async describeOccupant(port) {
        const info = await processManager.getPortProcess(port);
        if (!info)
            return '未知进程';
        return `${info.name}（PID ${info.pid}）`;
    }
}
