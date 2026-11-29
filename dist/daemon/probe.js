/**
 * 探测某个端口上是不是本应用的实例（GET /api/version）。
 *
 * 只认「答得上来、并且 app 字段是本应用」的：占着端口但不回话的算「没人」，别的程序的回答也算「没人」。
 */
import http from 'http';
import { APP_NAME } from '../types/index.js';
export function probeInstance(port, timeoutMs = 1500, host = '127.0.0.1') {
    return new Promise((resolve) => {
        const req = http.get({ host, port, path: '/api/version', timeout: timeoutMs, agent: false }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
                body += chunk;
                if (body.length > 4096)
                    req.destroy();
            });
            res.on('end', () => {
                try {
                    const info = JSON.parse(body);
                    // 升级前的旧版没有 app 字段，只回 { version, timestamp }：同样认作本应用（但没有 role，调用方会按「旧实例」处理）
                    const isLegacy = info['app'] === undefined && typeof info['version'] === 'string' && typeof info['timestamp'] === 'string';
                    if (info['app'] !== APP_NAME && !isLegacy)
                        return resolve(undefined);
                    resolve({
                        app: APP_NAME,
                        version: typeof info['version'] === 'string' ? info['version'] : '',
                        role: info['role'] === 'daemon' ? 'daemon' : undefined,
                        protocol: typeof info['protocol'] === 'number' ? info['protocol'] : undefined,
                        buildId: typeof info['buildId'] === 'string' ? info['buildId'] : undefined,
                        pid: typeof info['pid'] === 'number' ? info['pid'] : undefined
                    });
                }
                catch {
                    resolve(undefined);
                }
            });
            res.on('error', () => resolve(undefined));
        });
        req.on('timeout', () => {
            req.destroy();
            resolve(undefined);
        });
        req.on('error', () => resolve(undefined));
    });
}
