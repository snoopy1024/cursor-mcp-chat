/**
 * stdio-bootstrap
 * ============================================================
 * 必须作为进程入口的【第一个 import】加载
 * ES module 下所有 import 的 top-level 代码都会在主文件代码之前执行，
 * 所以把 stdout 保护放进一个独立模块、让它变成第一个被 require 的依赖
 *
 * 作用：当 MCP_TRANSPORT_MODE=stdio 时，锁住 stdout
 *   - console.log / console.info / console.debug 都重绑到 stderr
 *   - 避免任何库启动期输出污染 MCP JSON-RPC 协议流
 *   - MCP stdio transport 独占 stdout，用来发 JSON-RPC 消息
 * ============================================================
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
const isStdioMcp = process.env['MCP_TRANSPORT_MODE'] === 'stdio';
// 诊断日志：默认关闭。开着的话每条发往 stdout 的消息（含 AI 收到的回复内容）都会同步追加进临时目录的文件，
// 而且按进程号命名、从不清理——日常使用没必要。排查传输问题时设 MCP_STDIO_DIAG=1 再开。
const DIAG_ENABLED = process.env['MCP_STDIO_DIAG'] === '1' || process.env['MCP_STDIO_DIAG_ALIVE'] === '1';
const __diagLogPath = path.join(os.tmpdir(), `mcp-stdio-diag-${process.pid}.log`);
function diagLog(...args) {
    if (!DIAG_ENABLED)
        return;
    try {
        const line = `[${new Date().toISOString()}] ` +
            args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ') +
            '\n';
        fs.appendFileSync(__diagLogPath, line);
    }
    catch {
        /* ignore */
    }
}
/** 这段输出是不是 JSON-RPC（第一个非空白字符是 { 或 [）：只看开头几个字节，不复制整段内容（回复里可能带几 MB 的图片） */
function looksLikeJson(chunk) {
    if (typeof chunk === 'string') {
        for (let i = 0; i < chunk.length; i++) {
            const c = chunk.charCodeAt(i);
            if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d)
                continue;
            return c === 0x7b || c === 0x5b;
        }
        return false;
    }
    if (chunk instanceof Uint8Array) {
        for (let i = 0; i < chunk.length; i++) {
            const c = chunk[i];
            if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d)
                continue;
            return c === 0x7b || c === 0x5b;
        }
        return false;
    }
    return looksLikeJson(String(chunk));
}
if (isStdioMcp) {
    diagLog('=== stdio-bootstrap active, pid=' + process.pid + ' ===');
    diagLog('cwd=' + process.cwd());
    diagLog('argv=' + JSON.stringify(process.argv));
    diagLog('env MCP_*=' + JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('MCP_')))));
    const toStderr = (...args) => {
        process.stderr.write(args
            .map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a)))
            .join(' ') + '\n');
    };
    // 把 stdout 方向的 console 方法全部重绑到 stderr
    console.log = toStderr;
    console.info = toStderr;
    console.debug = toStderr;
    // 保险：直接拦截 process.stdout.write，只允许以 `{` 开头的 JSON-RPC 字符串通过
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk, ...rest) => {
        try {
            if (DIAG_ENABLED) {
                const str = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
                diagLog('[stdout->]', str.trimStart().slice(0, 500));
            }
            // 只有以 { 或 [ 开头的才是 MCP JSON-RPC，其他一律扔 stderr
            if (looksLikeJson(chunk)) {
                return origStdoutWrite(chunk, ...rest);
            }
            else {
                diagLog('[REDIRECTED to stderr]');
                return process.stderr.write(chunk, ...rest);
            }
        }
        catch {
            return origStdoutWrite(chunk, ...rest);
        }
    });
    // 监听所有的进程事件
    process.on('exit', code => diagLog(`[process.exit] code=${code}`));
    process.on('uncaughtException', e => {
        process.stderr.write(`[uncaughtException] ${e.stack || e.message}\n`);
        diagLog('[uncaughtException]', e.message, e.stack);
    });
    process.on('unhandledRejection', (r) => {
        process.stderr.write(`[unhandledRejection] ${r?.stack || r?.message || String(r)}\n`);
        diagLog('[unhandledRejection]', r?.message || String(r));
    });
    process.on('SIGTERM', () => diagLog('[SIGTERM]'));
    process.on('SIGINT', () => diagLog('[SIGINT]'));
    process.stdin.on('end', () => diagLog('[stdin END]'));
    process.stdin.on('close', () => diagLog('[stdin CLOSE]'));
    process.stdin.on('error', e => diagLog('[stdin ERROR]', e.message));
    process.stdout.on('error', e => diagLog('[stdout ERROR]', e.message));
    // “还活着”的心跳只在排查传输问题时才需要（MCP_STDIO_DIAG_ALIVE=1）；默认不开，免得每个进程每秒都写一次磁盘
    if (process.env['MCP_STDIO_DIAG_ALIVE'] === '1') {
        setInterval(() => diagLog('[alive] uptime=' + process.uptime().toFixed(2) + 's'), 1000).unref();
    }
}
export const STDIO_BOOTSTRAP_ACTIVE = isStdioMcp;
export { diagLog };
