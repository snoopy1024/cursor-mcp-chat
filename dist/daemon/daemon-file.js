/**
 * 后台服务的登记文件（数据目录下的 daemon.json）：
 * 后台启动成功、真的占住端口之后才写；MCP 进程读它拿到访问令牌。退出时只删自己写的那份。
 */
import fs from 'fs';
import path from 'path';
import { getDataDir } from '../utils/data-dir.js';
export const daemonFilePath = () => path.join(getDataDir(), 'daemon.json');
export const daemonLogPath = () => path.join(getDataDir(), 'daemon.log');
export function writeDaemonFile(info) {
    const fp = daemonFilePath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    // 先写临时文件再改名：别的进程不会读到写了一半的内容；令牌只许自己读
    const tmp = `${fp}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(info), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, fp);
}
export function readDaemonFile() {
    try {
        const parsed = JSON.parse(fs.readFileSync(daemonFilePath(), 'utf8'));
        const ok = typeof parsed.pid === 'number' &&
            typeof parsed.port === 'number' &&
            typeof parsed.token === 'string' && parsed.token.length > 0 &&
            typeof parsed.protocol === 'number' &&
            typeof parsed.version === 'string' &&
            typeof parsed.buildId === 'string' &&
            typeof parsed.startedAt === 'number';
        return ok ? parsed : undefined;
    }
    catch {
        return undefined;
    }
}
/** 只删属于这个进程的登记（别的后台刚接手时，不能把人家的删了） */
export function removeDaemonFile(pid = process.pid) {
    try {
        if (readDaemonFile()?.pid === pid)
            fs.rmSync(daemonFilePath(), { force: true });
    }
    catch {
        /* 删不掉就留着：下一个后台启动会覆盖，读的人也会核对 pid */
    }
}
/** 日志超过上限就换成 .old（只留一份），免得后台长期运行把磁盘写满 */
export function rotateDaemonLog(maxBytes = 1024 * 1024) {
    try {
        const fp = daemonLogPath();
        if (fs.statSync(fp).size > maxBytes)
            fs.renameSync(fp, `${fp}.old`);
    }
    catch {
        /* 没有日志文件，不需要处理 */
    }
}
