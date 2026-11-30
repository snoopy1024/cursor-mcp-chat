/**
 * 可选钩子（包根目录 hooks/ 下的脚本）：直接把脚本跑起来验证。
 * - feedback-sound：放行 + 在后台调 afplay 播同目录的提示音
 * - max-guard：MAX 开关打开时拦截；其余放行；出任何错都放行；MCP 事件和提问事件的回复格式不同
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ROOT = process.cwd();
const SOUND_SH = path.join(ROOT, 'hooks', 'feedback-sound', 'feedback-sound.sh');
const GUARD_PY = path.join(ROOT, 'hooks', 'max-guard', 'max_guard.py');

const hasPython = spawnSync('python3', ['--version']).status === 0;
const itPy = hasPython ? test : test.skip;
const itUnix = process.platform === 'win32' ? test.skip : test;

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-extra-hooks-')); });
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
}

describe('hooks/feedback-sound：AI 调 collect_feedback 前响一声', () => {
  itUnix('放行，并在后台用同目录的 feedback-ding.mp3 调 afplay', async () => {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const record = path.join(tmp, 'afplay-args.txt');
    fs.writeFileSync(path.join(bin, 'afplay'), `#!/bin/sh\necho "$@" > "${record}"\n`, { mode: 0o755 });

    const r = spawnSync('/bin/bash', [SOUND_SH], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ permission: 'allow' });

    await until(() => fs.existsSync(record) && fs.readFileSync(record, 'utf8').trim() !== '');
    const mp3 = path.join(path.dirname(SOUND_SH), 'feedback-ding.mp3');
    expect(fs.existsSync(mp3)).toBe(true);
    expect(fs.readFileSync(record, 'utf8').trim()).toBe(mp3);
  });

  itUnix('播放器不存在 / 播放失败也照样放行，绝不能挡住 AI 的汇报', () => {
    const r = spawnSync('/bin/bash', [SOUND_SH], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ permission: 'allow' });
  });
});

describe('hooks/max-guard：MAX / 高成本模式拦截', () => {
  /** 造一份最小的 Cursor 状态库：一个 MAX 开着的对话、一个没开的对话 */
  function makeStateDb(file: string): void {
    const script = [
      'import json, sqlite3, sys',
      'db = sqlite3.connect(sys.argv[1])',
      'db.execute("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB)")',
      'db.execute("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)")',
      'for cid, mx in (("conv-max", True), ("conv-normal", False)):',
      '    cfg = {"modelConfig": {"modelName": "claude-x", "maxMode": mx}}',
      '    db.execute("INSERT INTO cursorDiskKV VALUES (?, ?)", ("composerData:" + cid, json.dumps(cfg)))',
      'db.commit()'
    ].join('\n');
    const r = spawnSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`造测试库失败: ${r.stderr}`);
  }

  function runGuard(event: string, input: unknown, env: Record<string, string> = {}): { out: any; stdout: string; status: number | null } {
    const r = spawnSync('python3', ['-I', GUARD_PY, event], {
      input: typeof input === 'string' ? input : JSON.stringify(input),
      encoding: 'utf8',
      env: { ...process.env, MAX_GUARD_DB: path.join(tmp, 'state.vscdb'), MAX_GUARD_LOG: path.join(tmp, 'guard.log'), ...env }
    });
    return { out: r.stdout ? JSON.parse(r.stdout) : undefined, stdout: r.stdout, status: r.status };
  }

  itPy('提问时 MAX 开着：拦截，并告诉用户去关掉 MAX', () => {
    makeStateDb(path.join(tmp, 'state.vscdb'));
    const { out } = runGuard('beforeSubmitPrompt', { hook_event_name: 'beforeSubmitPrompt', conversation_id: 'conv-max' });
    expect(out.continue).toBe(false);
    expect(out.user_message).toContain('已拦截');
    expect(out.user_message).toContain('MAX');
  });

  itPy('MCP 调用时 MAX 开着：用 permission 格式拒绝，并让 AI 立刻结束本轮、不要重试', () => {
    makeStateDb(path.join(tmp, 'state.vscdb'));
    const { out } = runGuard('beforeMCPExecution', { hook_event_name: 'beforeMCPExecution', conversation_id: 'conv-max', tool_name: 'collect_feedback' });
    expect(out.permission).toBe('deny');
    expect(out.user_message).toContain('已拦截');
    expect(out.agent_message).toContain('BLOCKED BY LOCAL COST POLICY');
    expect(out.agent_message).toContain('Do not retry');
  });

  itPy('MAX 没开：两种事件都放行，各用各的回复格式', () => {
    makeStateDb(path.join(tmp, 'state.vscdb'));
    expect(runGuard('beforeSubmitPrompt', { conversation_id: 'conv-normal' }).out).toEqual({ continue: true });
    expect(runGuard('beforeMCPExecution', { conversation_id: 'conv-normal', tool_name: 'x' }).out).toEqual({ permission: 'allow' });
  });

  itPy('读不到状态库 / 输入不是 JSON：放行（出错一律放行），MCP 事件仍回 permission 格式', () => {
    // 状态库不存在
    expect(runGuard('beforeMCPExecution', { conversation_id: 'conv-max' }).out).toEqual({ permission: 'allow' });
    // 输入是乱码：事件名取命令行第一个参数，回复格式不能错（MCP 事件回错格式会把工具调用挡掉）
    const garbage = runGuard('beforeMCPExecution', '这不是 JSON {{{');
    expect(garbage.status).toBe(0);
    expect(garbage.out).toEqual({ permission: 'allow' });
    expect(runGuard('beforeSubmitPrompt', '').out).toEqual({ continue: true });
  });

  itPy('日志：MAX_GUARD_LOG 指定位置；没指定时落在数据目录（MCP_FEEDBACK_DATA_DIR），绝不写到脚本旁边', () => {
    makeStateDb(path.join(tmp, 'state.vscdb'));
    runGuard('beforeMCPExecution', {
      conversation_id: 'conv-max',
      tool_name: 'collect_feedback',
      tool_input: { work_summary: 'SECRET-TOOL-INPUT' },
      prompt: 'SECRET-PROMPT'
    });
    const log = fs.readFileSync(path.join(tmp, 'guard.log'), 'utf8');
    expect(log).toContain('BLOCK');
    expect(log).toContain('mcp:collect_feedback');
    expect(log).not.toContain('SECRET'); // 只记模型和决定，绝不记工具入参 / 提示词

    const dataDir = path.join(tmp, 'data');
    const r = spawnSync('python3', ['-I', GUARD_PY, 'beforeSubmitPrompt'], {
      input: JSON.stringify({ conversation_id: 'conv-normal' }),
      encoding: 'utf8',
      env: { ...process.env, MAX_GUARD_DB: path.join(tmp, 'state.vscdb'), MCP_FEEDBACK_DATA_DIR: dataDir, MAX_GUARD_LOG: '' }
    });
    expect(r.status).toBe(0);
    expect(fs.readFileSync(path.join(dataDir, 'max-guard.log'), 'utf8')).toContain('ALLOW');
    expect(fs.existsSync(path.join(path.dirname(GUARD_PY), 'max-guard.log'))).toBe(false);
  });
});
