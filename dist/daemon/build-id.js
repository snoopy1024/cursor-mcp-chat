/**
 * 这一份代码的「构建标识」：版本号 + 本文件的修改时间。
 * 重新 build / 升级之后它会变，MCP 进程据此发现后台还是旧代码，在没人等回复时换成新的。
 */
import fs from 'fs';
import { fileURLToPath } from 'url';
import { VERSION } from '../version.js';
export function currentBuildId() {
    let stamp = 0;
    try {
        stamp = Math.floor(fs.statSync(fileURLToPath(import.meta.url)).mtimeMs);
    }
    catch {
        /* 读不到就只比版本号 */
    }
    return `${VERSION}+${stamp}`;
}
