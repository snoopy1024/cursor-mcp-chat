/**
 * cursor-mcp-chat - 跨平台进程查询
 *
 * 只用来查「谁占着某个端口」，好在报错时告诉用户；不结束任何进程。
 */
import { exec } from 'child_process';
import { promisify } from 'util';
import { logger } from './logger.js';
const execAsync = promisify(exec);
export class ProcessManager {
    isWindows = process.platform === 'win32';
    /** 获取占用指定端口的进程信息 */
    async getPortProcess(port) {
        try {
            return this.isWindows ? await this.getPortProcessWindows(port) : await this.getPortProcessUnix(port);
        }
        catch (error) {
            logger.debug(`获取端口 ${port} 进程信息失败:`, error);
            return null;
        }
    }
    async getPortProcessWindows(port) {
        // netstat 一行形如：TCP  127.0.0.1:18053  0.0.0.0:0  LISTENING  1234
        const { stdout } = await execAsync(`netstat -ano | findstr :${port}`);
        for (const line of stdout.trim().split('\n')) {
            const parts = line.trim().split(/\s+/);
            if (parts.length < 5 || !parts[1]?.endsWith(`:${port}`))
                continue;
            const pid = parseInt(parts[4] ?? '', 10);
            if (isNaN(pid))
                continue;
            try {
                const { stdout: listing } = await execAsync(`tasklist /FI "PID eq ${pid}" /FO CSV`);
                const name = listing.trim().split('\n')[1]?.split(',')[0]?.replace(/"/g, '') || 'Unknown';
                return { pid, name, command: name, port };
            }
            catch (error) {
                logger.debug(`获取PID ${pid} 详细信息失败:`, error);
                return { pid, name: 'Unknown', command: 'Unknown', port };
            }
        }
        return null;
    }
    async getPortProcessUnix(port) {
        const { stdout } = await execAsync(`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`);
        const pid = parseInt(stdout.trim().split('\n')[0] ?? '', 10);
        if (isNaN(pid))
            return null;
        try {
            const { stdout: line } = await execAsync(`ps -p ${pid} -o comm=,args=`);
            const command = line.trim().split('\n')[0] || 'Unknown';
            return { pid, name: command.split(/\s+/)[0] || 'Unknown', command, port };
        }
        catch (error) {
            logger.debug(`获取PID ${pid} 详细信息失败:`, error);
            return { pid, name: 'Unknown', command: 'Unknown', port };
        }
    }
}
// 导出单例实例
export const processManager = new ProcessManager();
