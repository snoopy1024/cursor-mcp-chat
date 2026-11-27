import { jest } from '@jest/globals';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import { isLoopbackAddress, registerPathRoutes } from '../server/routes/paths.js';
import { PickerUnsupportedError, type PickKind } from '../utils/native-picker.js';

let dir: string;
let file: string;
let server: http.Server | undefined;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cf-pathroute-')));
  file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, 'hi');
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(pick?: (kind: PickKind) => Promise<string[]>): Promise<string> {
  const app = express();
  app.use(express.json());
  registerPathRoutes(app, pick ? { pick } : {});
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  return `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
}

const post = (base: string, url: string, body: unknown) =>
  fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('isLoopbackAddress：只认本机', () => {
  test.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('%s 是本机', (a) => expect(isLoopbackAddress(a)).toBe(true));
  test.each(['192.168.1.20', '10.0.0.2', '::ffff:192.168.1.20', '', undefined])('%s 不是本机', (a) => expect(isLoopbackAddress(a)).toBe(false));
});

describe('POST /api/paths/stat', () => {
  test('返回每条路径的存在性和类型', async () => {
    const base = await start();
    const res = await post(base, '/api/paths/stat', { paths: [file, dir, path.join(dir, 'nope')] });
    const data = (await res.json()) as { success: boolean; items: Array<{ exists: boolean; kind?: string }> };
    expect(res.status).toBe(200);
    expect(data.items.map((i) => [i.exists, i.kind])).toEqual([
      [true, 'file'],
      [true, 'folder'],
      [false, undefined],
    ]);
  });

  test('没传 paths：400', async () => {
    const base = await start();
    expect((await post(base, '/api/paths/stat', {})).status).toBe(400);
  });
});

describe('POST /api/paths/pick', () => {
  test('返回选中的路径（只保留真实存在的）', async () => {
    const base = await start(async () => [file, path.join(dir, 'gone')]);
    const data = (await (await post(base, '/api/paths/pick', { kind: 'file' })).json()) as { items: Array<{ path: string }>; cancelled: boolean };
    expect(data.cancelled).toBe(false);
    expect(data.items.map((i) => i.path)).toEqual([file]);
  });

  test('把 kind 原样交给选择框', async () => {
    const pick = jest.fn(async (_kind: PickKind) => [] as string[]);
    const base = await start(pick);
    await post(base, '/api/paths/pick', { kind: 'folder' });
    expect(pick).toHaveBeenCalledWith('folder');
  });

  test('用户点了取消：success 且 cancelled=true', async () => {
    const base = await start(async () => []);
    const data = (await (await post(base, '/api/paths/pick', { kind: 'file' })).json()) as { success: boolean; cancelled: boolean; items: unknown[] };
    expect(data).toMatchObject({ success: true, cancelled: true, items: [] });
  });

  test('kind 不对：400，不会去弹框', async () => {
    const pick = jest.fn(async () => [] as string[]);
    const base = await start(pick);
    expect((await post(base, '/api/paths/pick', { kind: 'both' })).status).toBe(400);
    expect(pick).not.toHaveBeenCalled();
  });

  test('系统不支持弹框：501，提示直接粘贴路径', async () => {
    const base = await start(async () => {
      throw new PickerUnsupportedError('没有找到 zenity');
    });
    const res = await post(base, '/api/paths/pick', { kind: 'file' });
    const data = (await res.json()) as { error: string };
    expect(res.status).toBe(501);
    expect(data.error).toContain('粘贴');
  });

  test('弹框出错：500 带原因', async () => {
    const base = await start(async () => {
      throw new Error('boom');
    });
    const res = await post(base, '/api/paths/pick', { kind: 'file' });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toContain('boom');
  });

  test('选择框还开着时再点：409，不会叠出第二个框；关掉后可以再弹', async () => {
    let release: (v: string[]) => void = () => undefined;
    const pick = jest.fn(() => new Promise<string[]>((resolve) => (release = resolve)));
    const base = await start(pick);

    const first = post(base, '/api/paths/pick', { kind: 'file' });
    await new Promise((r) => setTimeout(r, 50));
    expect((await post(base, '/api/paths/pick', { kind: 'file' })).status).toBe(409);
    expect(pick).toHaveBeenCalledTimes(1);

    release([file]);
    expect((await first).status).toBe(200);
    pick.mockImplementationOnce(async () => [file]);
    expect((await post(base, '/api/paths/pick', { kind: 'file' })).status).toBe(200);
  });
});
