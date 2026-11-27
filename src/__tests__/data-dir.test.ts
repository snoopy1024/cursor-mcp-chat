import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDataDir, isNpmInstall, migrateLegacyData } from '../utils/data-dir.js';

describe('数据目录', () => {
  let tmp: string;
  const saved = process.env['MCP_FEEDBACK_DATA_DIR'];

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-datadir-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (saved === undefined) delete process.env['MCP_FEEDBACK_DATA_DIR'];
    else process.env['MCP_FEEDBACK_DATA_DIR'] = saved;
  });

  it('环境变量优先', () => {
    process.env['MCP_FEEDBACK_DATA_DIR'] = tmp;
    expect(getDataDir()).toBe(tmp);
  });

  it('首次启用时把旧目录复制过去，并跳过临时文件/日志/锁', () => {
    const legacy = path.join(tmp, 'legacy');
    const target = path.join(tmp, 'pkg', 'data');
    fs.mkdirSync(path.join(legacy, 'threads', 't1.files'), { recursive: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'threads', 'index.json'), '[1]');
    fs.writeFileSync(path.join(legacy, 'threads', 't1.files', 'a.png'), 'x');
    fs.writeFileSync(path.join(legacy, 'hook-debug.log'), 'noise');
    fs.writeFileSync(path.join(legacy, 'x.json.123.tmp'), 'noise');

    expect(migrateLegacyData(legacy, target)).toBe(true);
    expect(fs.readFileSync(path.join(target, 'threads', 'index.json'), 'utf8')).toBe('[1]');
    expect(fs.existsSync(path.join(target, 'threads', 't1.files', 'a.png'))).toBe(true);
    expect(fs.existsSync(path.join(target, 'hook-debug.log'))).toBe(false);
    expect(fs.existsSync(path.join(target, 'x.json.123.tmp'))).toBe(false);
    expect(fs.existsSync(legacy)).toBe(true); // 旧目录原样保留
    expect(fs.readdirSync(path.dirname(target)).filter((n) => n.includes('migrating'))).toEqual([]);
  });

  it('目标已存在或没有旧目录时不动任何东西', () => {
    const legacy = path.join(tmp, 'legacy');
    const target = path.join(tmp, 'data');
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, 'a'), '1');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'b'), '2');

    expect(migrateLegacyData(legacy, target)).toBe(false);
    expect(fs.readdirSync(target)).toEqual(['b']);
    expect(migrateLegacyData(path.join(tmp, 'nope'), path.join(tmp, 'data2'))).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'data2'))).toBe(false);
  });

  it('npm 装出来的包（全局 / npx 缓存 / pnpm / Windows 路径）一律算 npm 安装，数据不能放在包目录里', () => {
    expect(isNpmInstall('/opt/homebrew/lib/node_modules/cursor-mcp-chat')).toBe(true);
    expect(isNpmInstall('/Users/a/.npm/_npx/abc123/node_modules/cursor-mcp-chat')).toBe(true);
    expect(isNpmInstall('/p/node_modules/.pnpm/cursor-mcp-chat@1.0.0/node_modules/cursor-mcp-chat')).toBe(true);
    expect(isNpmInstall('C:\\Users\\Bob\\AppData\\Roaming\\npm\\node_modules\\cursor-mcp-chat')).toBe(true);
  });

  it('git clone 出来的源码目录不算 npm 安装（继续用旁边的 data/）', () => {
    expect(isNpmInstall('/Users/k/Downloads/cursor-feedback')).toBe(false);
    expect(isNpmInstall('C:\\work\\cursor-mcp-chat')).toBe(false);
  });
});
