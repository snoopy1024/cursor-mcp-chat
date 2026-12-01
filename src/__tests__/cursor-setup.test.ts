import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  NODE_MEMORY_FLAG,
  SERVER_KEY,
  mergeHooksConfig,
  mergeMcpConfig,
  quoteArg,
  removeFromHooksConfig,
  removeFromMcpConfig
} from '../setup/cursor-config.js';
import { SetupError, findPython, isNpxCache, runSetup, stableNodePath } from '../setup/run-setup.js';
import { buildRule } from '../setup/rule-template.js';

const target = { nodePath: '/usr/local/bin/node', packageRoot: '/g/lib/node_modules/cursor-mcp-chat' };

const hooksOf = (cfg: any, event: string): any[] => cfg.hooks[event] ?? [];
const ours = (list: any[]) => list.filter((e) => /hooks[\\/](claim|queued|stop)-hook\.js/.test(e.command));

describe('setup：mcp.json 合并', () => {
  test('加一条本应用的 MCP，别的 MCP 原样保留', () => {
    const out = mergeMcpConfig({ mcpServers: { other: { command: 'x' } }, theme: 1 }, target);
    expect(out.mcpServers.other).toEqual({ command: 'x' });
    expect(out.theme).toBe(1);
    expect(out.mcpServers[SERVER_KEY]).toEqual({
      command: '/usr/local/bin/node',
      args: [NODE_MEMORY_FLAG, path.join(target.packageRoot, 'dist', 'cli.js')],
      timeout: 3600000,
      env: { MCP_TRANSPORT_MODE: 'stdio' }
    });
  });

  test('只有指定了端口才写 MCP_WEB_PORT；重复运行结果不变，用户自己加的 env 不丢', () => {
    const first = mergeMcpConfig({ mcpServers: { [SERVER_KEY]: { env: { LOG_LEVEL: 'debug' }, disabled: false } } }, { ...target, port: 19000 });
    expect(first.mcpServers[SERVER_KEY].env).toEqual({ LOG_LEVEL: 'debug', MCP_TRANSPORT_MODE: 'stdio', MCP_WEB_PORT: '19000' });
    expect(first.mcpServers[SERVER_KEY].disabled).toBe(false);
    expect(mergeMcpConfig(first, { ...target, port: 19000 })).toEqual(first);
  });

  test('文件不存在（undefined）也能生成', () => {
    expect(Object.keys(mergeMcpConfig(undefined, target).mcpServers)).toEqual([SERVER_KEY]);
  });

  test('撤销：只删本应用那一条', () => {
    const merged = mergeMcpConfig({ mcpServers: { other: { command: 'x' } } }, target);
    expect(removeFromMcpConfig(merged).mcpServers).toEqual({ other: { command: 'x' } });
  });
});

describe('setup：hooks.json 合并', () => {
  const foreign = { command: 'python3 /me/max_guard.py', timeout: 10 };

  test('三个事件各加一条；claim 只匹配 collect_feedback；stop 带 --tool-prefix 和 loop_limit', () => {
    const cfg = mergeHooksConfig({ version: 1, hooks: { beforeMCPExecution: [foreign] } }, target);
    expect(cfg.version).toBe(1);
    expect(hooksOf(cfg, 'beforeMCPExecution')[0]).toEqual(foreign); // 别人的钩子原样、顺序不动
    const claim = ours(hooksOf(cfg, 'beforeMCPExecution'));
    expect(claim).toHaveLength(1);
    expect(claim[0]).toMatchObject({ matcher: 'collect_feedback', timeout: 10 });
    expect(ours(hooksOf(cfg, 'postToolUse'))).toHaveLength(1);
    const stop = ours(hooksOf(cfg, 'stop'));
    expect(stop).toHaveLength(1);
    expect(stop[0].command).toContain(`--tool-prefix ${SERVER_KEY}`);
    expect(stop[0].loop_limit).toBe(6);
  });

  test('重复运行不会产生重复条目；换了安装位置会把旧路径的条目替换掉', () => {
    const once = mergeHooksConfig(undefined, target);
    expect(mergeHooksConfig(once, target)).toEqual(once);

    const moved = mergeHooksConfig(once, { nodePath: '/n/node', packageRoot: '/elsewhere/cursor-mcp-chat' });
    for (const event of ['beforeMCPExecution', 'postToolUse', 'stop']) {
      const mine = ours(hooksOf(moved, event));
      expect(mine).toHaveLength(1);
      expect(mine[0].command).toContain('/elsewhere/cursor-mcp-chat');
    }
  });

  test('Windows 路径里有空格：node 和脚本路径都要加引号，JSON 里的反斜杠不能丢', () => {
    const win = {
      nodePath: 'C:\\Program Files\\nodejs\\node.exe',
      packageRoot: 'C:\\Users\\Bob Lee\\AppData\\Roaming\\npm\\node_modules\\cursor-mcp-chat'
    };
    const cmd = ours(hooksOf(mergeHooksConfig(undefined, win), 'postToolUse'))[0].command as string;
    expect(cmd.startsWith('"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\Bob Lee\\')).toBe(true);
    expect(cmd).toContain('queued-hook.js"');
    // 重新合并仍然认得出这是自己的条目（不会越加越多）
    const again = mergeHooksConfig(mergeHooksConfig(undefined, win), win);
    expect(ours(hooksOf(again, 'postToolUse'))).toHaveLength(1);
  });

  test('撤销：只删本应用的钩子，空事件一并清掉，别人的保留', () => {
    const merged = mergeHooksConfig({ hooks: { beforeMCPExecution: [foreign] } }, target);
    const removed = removeFromHooksConfig(merged);
    expect(removed.hooks).toEqual({ beforeMCPExecution: [foreign] });
  });

  test('quoteArg：普通路径原样，带空格 / 特殊字符才加引号', () => {
    expect(quoteArg('/usr/local/bin/node')).toBe('/usr/local/bin/node');
    expect(quoteArg('/Users/a b/x.js')).toBe('"/Users/a b/x.js"');
  });
});

describe('setup：可选钩子（--sound 响铃 / --max-guard 成本拦截）', () => {
  const py = '/opt/homebrew/bin/python3';
  const both = { ...target, sound: true, maxGuard: true, pythonPath: py };
  const root = target.packageRoot;
  const soundCmd = `/bin/bash ${path.join(root, 'hooks', 'feedback-sound', 'feedback-sound.sh')}`;
  const guardCmd = (event: string, base = root, python = py) => `${python} -I ${path.join(base, 'hooks', 'max-guard', 'max_guard.py')} ${event}`;
  const commands = (cfg: any, event: string): string[] => hooksOf(cfg, event).map((e) => e.command);
  // 别人放在别处的同名脚本：不在我们包的 hooks/<名字>/ 下，绝不能被当成自己的
  const foreign = { command: 'python3 /me/max_guard.py', timeout: 10 };

  test('默认一个都不装：只有核心钩子', () => {
    const cfg = mergeHooksConfig(undefined, target);
    expect(commands(cfg, 'beforeMCPExecution')).toHaveLength(1);
    expect(cfg.hooks['beforeSubmitPrompt']).toBeUndefined();
  });

  test('两个都装：beforeMCPExecution 的顺序是 响铃 → 拦截 → 认领对话；提问前也有拦截', () => {
    const cfg = mergeHooksConfig(undefined, both);
    const mcp = hooksOf(cfg, 'beforeMCPExecution');
    expect(mcp).toHaveLength(3);
    expect(mcp[0]).toEqual({ command: soundCmd, matcher: 'collect_feedback' });
    expect(mcp[1]).toEqual({ command: guardCmd('beforeMCPExecution'), timeout: 10 });
    expect(mcp[2].command).toContain('claim-hook.js');
    expect(hooksOf(cfg, 'beforeSubmitPrompt')).toEqual([{ command: guardCmd('beforeSubmitPrompt'), timeout: 10 }]);
  });

  test('重复运行不会重复；换了安装位置会把旧路径的条目替换掉', () => {
    const once = mergeHooksConfig(undefined, both);
    expect(mergeHooksConfig(once, both)).toEqual(once);

    const moved = mergeHooksConfig(once, { ...both, packageRoot: '/elsewhere/cursor-mcp-chat' });
    expect(commands(moved, 'beforeMCPExecution')).toHaveLength(3);
    expect(commands(moved, 'beforeSubmitPrompt')).toHaveLength(1);
    for (const c of [...commands(moved, 'beforeMCPExecution'), ...commands(moved, 'beforeSubmitPrompt')]) {
      expect(c).toContain('/elsewhere/cursor-mcp-chat');
    }
  });

  test('单纯再跑一遍 setup（比如换了 Node）不会把已装的可选钩子删掉；只带 --sound 也不会碰 MAX 拦截', () => {
    const installed = mergeHooksConfig(undefined, both);

    const plain = mergeHooksConfig(installed, { ...target, nodePath: '/new/node' });
    expect(commands(plain, 'beforeMCPExecution')).toEqual([soundCmd, guardCmd('beforeMCPExecution'), expect.stringContaining('/new/node')]);
    expect(hooksOf(plain, 'beforeSubmitPrompt')).toEqual(hooksOf(installed, 'beforeSubmitPrompt'));

    const soundOnly = mergeHooksConfig(installed, { ...target, sound: true });
    const mcp = commands(soundOnly, 'beforeMCPExecution');
    expect(mcp.filter((c) => c === soundCmd)).toHaveLength(1);
    expect(mcp).toContain(guardCmd('beforeMCPExecution'));
    expect(commands(soundOnly, 'beforeSubmitPrompt')).toEqual([guardCmd('beforeSubmitPrompt')]);
  });

  test('别人放在别处的同名脚本不会被当成自己的：保留，也不会被重写或撤销', () => {
    const cfg = mergeHooksConfig({ hooks: { beforeMCPExecution: [foreign], beforeSubmitPrompt: [foreign] } }, both);
    expect(hooksOf(cfg, 'beforeMCPExecution')[0]).toEqual(foreign);
    expect(hooksOf(cfg, 'beforeSubmitPrompt')[0]).toEqual(foreign);
    expect(removeFromHooksConfig(cfg).hooks).toEqual({ beforeMCPExecution: [foreign], beforeSubmitPrompt: [foreign] });
  });

  test('撤销：核心钩子和两个可选钩子一起撤掉', () => {
    expect(removeFromHooksConfig(mergeHooksConfig(undefined, both)).hooks).toEqual({});
  });

  test('--max-guard 没有 python 路径：直接报错，不写出一条跑不起来的命令', () => {
    expect(() => mergeHooksConfig(undefined, { ...target, maxGuard: true })).toThrow(/pythonPath/);
  });

  test('路径里有空格：python 和脚本路径都要加引号', () => {
    const spaced = { ...target, maxGuard: true, pythonPath: '/Users/a b/bin/python3', packageRoot: '/Users/a b/cursor-mcp-chat' };
    const script = path.join(spaced.packageRoot, 'hooks', 'max-guard', 'max_guard.py');
    expect(commands(mergeHooksConfig(undefined, spaced), 'beforeSubmitPrompt')[0]).toBe(`"/Users/a b/bin/python3" -I "${script}" beforeSubmitPrompt`);
  });
});

describe('setup：读写文件', () => {
  let tmp: string;
  let pkg: string;
  let cursorDir: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-setup-'));
    pkg = path.join(tmp, 'pkg');
    cursorDir = path.join(tmp, '.cursor');
    for (const f of ['cli.js', 'hooks/claim-hook.js', 'hooks/queued-hook.js', 'hooks/stop-hook.js']) {
      fs.mkdirSync(path.dirname(path.join(pkg, 'dist', f)), { recursive: true });
      fs.writeFileSync(path.join(pkg, 'dist', f), '//');
    }
    // 可选钩子的脚本在包根目录的 hooks/ 下，不在 dist/ 里
    for (const f of ['feedback-sound/feedback-sound.sh', 'feedback-sound/feedback-ding.mp3', 'max-guard/max_guard.py']) {
      fs.mkdirSync(path.dirname(path.join(pkg, 'hooks', f)), { recursive: true });
      fs.writeFileSync(path.join(pkg, 'hooks', f), '#');
    }
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const run = (extra: Partial<Parameters<typeof runSetup>[0]> = {}) =>
    runSetup({ cursorDir, packageRoot: pkg, nodePath: '/n/node', ...extra });
  const baks = () => fs.readdirSync(cursorDir).filter((n) => n.includes('.bak-'));

  test('第一次：新建两个文件；第二次：没有变化，也不产生备份', () => {
    expect(run().map((c) => c.status)).toEqual(['created', 'created']);
    expect(JSON.parse(fs.readFileSync(path.join(cursorDir, 'mcp.json'), 'utf8')).mcpServers[SERVER_KEY].command).toBe('/n/node');
    expect(run().map((c) => c.status)).toEqual(['unchanged', 'unchanged']);
    expect(baks()).toEqual([]);
  });

  test('已有文件：先备份再改，别的内容不丢', () => {
    fs.mkdirSync(cursorDir, { recursive: true });
    const original = JSON.stringify({ mcpServers: { other: { command: 'x' } } });
    fs.writeFileSync(path.join(cursorDir, 'mcp.json'), original);

    const changes = run();
    expect(changes[0]!.status).toBe('updated');
    expect(fs.readFileSync(changes[0]!.backup!, 'utf8')).toBe(original);
    const after = JSON.parse(fs.readFileSync(path.join(cursorDir, 'mcp.json'), 'utf8'));
    expect(Object.keys(after.mcpServers).sort()).toEqual([SERVER_KEY, 'other'].sort());
  });

  test('任何一个文件不是合法 JSON：报错，而且两个文件都一个字不动', () => {
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(path.join(cursorDir, 'hooks.json'), '{ 坏了');
    expect(() => run()).toThrow(SetupError);
    expect(fs.existsSync(path.join(cursorDir, 'mcp.json'))).toBe(false);
    expect(fs.readFileSync(path.join(cursorDir, 'hooks.json'), 'utf8')).toBe('{ 坏了');
  });

  test('试运行：什么都不写', () => {
    expect(run({ dryRun: true }).map((c) => c.status)).toEqual(['created', 'created']);
    expect(fs.existsSync(cursorDir)).toBe(false);
  });

  test('--remove：只撤本应用的配置，其他保留', () => {
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(path.join(cursorDir, 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    run();
    run({ remove: true });
    const mcp = JSON.parse(fs.readFileSync(path.join(cursorDir, 'mcp.json'), 'utf8'));
    expect(mcp.mcpServers).toEqual({ other: { command: 'x' } });
    expect(JSON.parse(fs.readFileSync(path.join(cursorDir, 'hooks.json'), 'utf8')).hooks).toEqual({});
  });

  test('--rule：在指定目录生成规则文件，已存在就不覆盖', () => {
    const project = path.join(tmp, 'project');
    const ruleFile = path.join(project, '.cursor', 'rules', `${SERVER_KEY}.mdc`);
    expect(run({ ruleDir: project }).at(-1)).toMatchObject({ file: ruleFile, status: 'created' });
    expect(fs.readFileSync(ruleFile, 'utf8')).toBe(buildRule());
    fs.writeFileSync(ruleFile, '我改过的');
    expect(run({ ruleDir: project }).at(-1)).toMatchObject({ status: 'skipped' });
    expect(fs.readFileSync(ruleFile, 'utf8')).toBe('我改过的');
  });

  test('规则模板带着「不要留下后台任务」的约束，并且和 README 里贴出的原文逐字一致', () => {
    const rule = buildRule();
    expect(rule).toContain('block_until_ms: 0');
    expect(rule).toContain('AwaitShell');

    const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
    const fence = '```markdown\n';
    const start = readme.indexOf(fence, readme.indexOf('`setup --rule` 生成的规则原文：')) + fence.length;
    expect(readme.slice(start, readme.indexOf('\n```', start) + 1)).toBe(buildRule(SERVER_KEY));
  });

  test('npx 临时缓存里运行：拒绝，提示先全局安装', () => {
    expect(isNpxCache('/Users/a/.npm/_npx/abc/node_modules/cursor-mcp-chat')).toBe(true);
    expect(isNpxCache('/opt/homebrew/lib/node_modules/cursor-mcp-chat')).toBe(false);
    expect(() => run({ packageRoot: '/Users/a/.npm/_npx/abc/node_modules/cursor-mcp-chat' })).toThrow(/npm install -g/);
  });

  test('包没 build（缺 dist 文件）：报错而不是写出一份跑不起来的配置', () => {
    fs.rmSync(path.join(pkg, 'dist', 'hooks', 'stop-hook.js'));
    expect(() => run()).toThrow(/找不到/);
    expect(fs.existsSync(cursorDir)).toBe(false);
  });

  const readHooks = () => JSON.parse(fs.readFileSync(path.join(cursorDir, 'hooks.json'), 'utf8')).hooks;

  const itUnix = process.platform === 'win32' ? test.skip : test;
  itUnix('改写已有文件时保留原来的权限：mcp.json 里常放着 token，0600 不能变成人人可读', () => {
    fs.mkdirSync(cursorDir, { recursive: true });
    const secret = path.join(cursorDir, 'mcp.json');
    fs.writeFileSync(secret, JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
    fs.chmodSync(secret, 0o600);
    expect(run()[0]!.status).toBe('updated');
    expect(fs.statSync(secret).mode & 0o777).toBe(0o600);
  });

  test('--sound --max-guard：写进 hooks.json；--remove 全部撤掉；单纯再跑 setup 不会丢掉它们', () => {
    run({ sound: true, maxGuard: true, pythonPath: '/n/python3', platform: 'darwin' });
    expect(readHooks().beforeMCPExecution).toHaveLength(3);
    expect(readHooks().beforeSubmitPrompt).toHaveLength(1);

    run();
    expect(readHooks().beforeMCPExecution).toHaveLength(3);
    expect(readHooks().beforeSubmitPrompt).toHaveLength(1);

    run({ remove: true });
    expect(readHooks()).toEqual({});
  });

  test('--sound 不在 macOS：报错，什么都不写', () => {
    expect(() => run({ sound: true, platform: 'linux' })).toThrow(/macOS/);
    expect(fs.existsSync(cursorDir)).toBe(false);
  });

  test('--sound / --max-guard 缺脚本文件：报错，什么都不写', () => {
    fs.rmSync(path.join(pkg, 'hooks', 'feedback-sound', 'feedback-ding.mp3'));
    expect(() => run({ sound: true, platform: 'darwin' })).toThrow(/找不到/);
    fs.rmSync(path.join(pkg, 'hooks', 'max-guard', 'max_guard.py'));
    expect(() => run({ maxGuard: true, pythonPath: '/n/python3' })).toThrow(/找不到/);
    expect(fs.existsSync(cursorDir)).toBe(false);
  });

  test('--max-guard 在 PATH 里找不到 python3：报错，提示装 Python 3', () => {
    const saved = process.env['PATH'];
    process.env['PATH'] = path.join(tmp, 'no-python-here');
    try {
      expect(() => run({ maxGuard: true })).toThrow(/Python 3/);
    } finally {
      if (saved === undefined) delete process.env['PATH'];
      else process.env['PATH'] = saved;
    }
    expect(fs.existsSync(cursorDir)).toBe(false);
  });
});

describe('setup：找 python3（写进钩子的要是绝对路径）', () => {
  let tmp: string;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-py-')); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  test('取 PATH 里第一个有 python3 的目录；都没有就返回 undefined', () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(b, 'python3'), '');
    expect(findPython(`${a}:${b}`, 'linux')).toBe(path.join(b, 'python3'));
    expect(findPython(a, 'linux')).toBeUndefined();
    expect(findPython('', 'linux')).toBeUndefined();
  });

  test('目录不算：同名的是文件夹时跳过', () => {
    fs.mkdirSync(path.join(tmp, 'python3'));
    expect(findPython(tmp, 'linux')).toBeUndefined();
  });

  test('Windows：找 python.exe，用分号分隔', () => {
    const a = path.join(tmp, 'a');
    const b = path.join(tmp, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(b, 'python.exe'), '');
    expect(findPython(`${a};${b}`, 'win32')).toBe(path.join(b, 'python.exe'));
  });
});

describe('规则模板', () => {
  test('用的是 mcp.json 里的名字当工具前缀，并覆盖 汇报 / 等待 / 指令 / 结束 四件事', () => {
    const rule = buildRule('my-chat');
    expect(rule).toContain('alwaysApply: true');
    for (const t of ['collect_feedback', 'wait_feedback', 'check_pending_instructions']) expect(rule).toContain(`my-chat.${t}`);
    expect(rule).toContain('waiting');
    expect(rule).toContain('timed_out');
  });
});

describe('setup：node 路径要选升级后还在的那条', () => {
  const itUnix = process.platform === 'win32' ? test.skip : test;
  let tmp: string;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-node-')); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  itUnix('PATH 里有指向同一个 node 的符号链接（如 Homebrew 的 bin/node）：用它，不用带版本号的真实路径', () => {
    const cellar = path.join(tmp, 'Cellar', 'node', '25.2.1', 'bin');
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(cellar, { recursive: true });
    fs.mkdirSync(bin);
    const realNode = path.join(cellar, 'node');
    fs.writeFileSync(realNode, '');
    fs.symlinkSync(realNode, path.join(bin, 'node'));
    expect(stableNodePath(realNode, `/nonexistent:${bin}`, 'linux')).toBe(path.join(bin, 'node'));
  });

  itUnix('PATH 里找不到同一个 node：退回 execPath', () => {
    const real = path.join(tmp, 'node');
    fs.writeFileSync(real, '');
    expect(stableNodePath(real, '/nonexistent', 'linux')).toBe(real);
    expect(stableNodePath(real, undefined, 'linux')).toBe(real);
    expect(stableNodePath('/does/not/exist/node', '/bin', 'linux')).toBe('/does/not/exist/node');
  });
});
