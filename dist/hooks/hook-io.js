// 钩子的标准输入/输出：stdin 读一份 JSON，stdout 只写一份 JSON。
// stdout 上任何多余内容都会让 Cursor 解析失败，所以日志一律不走 stdout。
const STDIN_TIMEOUT_MS = 3000;
/** 读取 Cursor 传来的 JSON。stdin 迟迟不关闭或内容损坏时返回空对象，绝不抛错 */
export function readHookPayload() {
    return new Promise((resolve) => {
        const chunks = [];
        let settled = false;
        const finish = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            try {
                const raw = Buffer.concat(chunks).toString('utf8').trim();
                const parsed = raw ? JSON.parse(raw) : {};
                resolve(parsed && typeof parsed === 'object' ? parsed : {});
            }
            catch {
                resolve({});
            }
        };
        const timer = setTimeout(finish, STDIN_TIMEOUT_MS);
        process.stdin.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        process.stdin.on('end', finish);
        process.stdin.on('error', finish);
    });
}
export function writeHookOutput(output) {
    process.stdout.write(JSON.stringify(output) + '\n');
}
//# sourceMappingURL=hook-io.js.map