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
import { SetupError, isNpxCache, runSetup, stableNodePath } from '../setup/run-setup.js';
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
