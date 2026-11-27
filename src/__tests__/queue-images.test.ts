import fs from 'fs';
import os from 'os';
import path from 'path';
import { createDefaultConfig } from '../config/index.js';
import { WebServer } from '../server/web-server.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';
import { buildPendingToolContent } from '../utils/pending-images.js';
import { buildContext } from '../hooks/inject-queued.js';
import { MAX_IMAGES_PER_MESSAGE } from '../utils/limits.js';

// 1x1 的真 PNG（图片处理器会真的解码它）
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const img = (name = 'a.png') => ({ name, data: `data:image/png;base64,${PNG_B64}`, type: 'image/png', size: 70 });

beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-qimg-test-'));
});

describe('每条消息最多 6 张图', () => {
  test('上限是 6', () => {
    expect(MAX_IMAGES_PER_MESSAGE).toBe(6);
  });
});

describe('排队存储：带图片', () => {
  const stored = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ name: `p${i}.png`, type: 'image/png', size: 70, file: `f${i}.png`, path: `/tmp/f${i}.png` }));

  test('只有图片、没有文字也能入队', () => {
    const inst = PendingInstructionStore.add('', { threadId: 't', images: stored(1) });

    expect(inst.content).toBe('');
    expect(PendingInstructionStore.list()[0]?.images).toHaveLength(1);
  });

  test('文字和图片都没有：拒绝', () => {
    expect(() => PendingInstructionStore.add('   ', { threadId: 't' })).toThrow();
  });

  test('取走后图片信息随指令一起进历史', () => {
    PendingInstructionStore.add('看图', { threadId: 't', images: stored(2) });

    const taken = PendingInstructionStore.consumeForThreads(['t']);

    expect(taken[0]?.images).toHaveLength(2);
    expect(PendingInstructionStore.history()[0]?.images).toHaveLength(2);
  });
});

describe('接口：上传 / 排队带图 / 撤回带回图', () => {
  let webServer: WebServer;
  let base: string;

  beforeEach(async () => {
    const config = createDefaultConfig();
    config.webPort = 0;
    config.logLevel = 'error';
    webServer = new WebServer(config);
    (webServer as any).openFeedbackPage = async () => undefined;
    await webServer.start();
    base = `http://localhost:${webServer.getPort()}`;
  });
  afterEach(async () => {
    await webServer.stop();
  });

  const post = async (url: string, body: unknown) => {
    const res = await fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const newThread = () => ThreadStore.create({ title: 't', titleSource: 'ai' }).id;
  const upload = async (threadId: string, n = 1) => {
    const r = await post(`/api/threads/${threadId}/images`, { images: Array.from({ length: n }, (_, i) => img(`s${i}.png`)) });
    return r.body.images as { file: string; url: string; name: string }[];
  };

  test('上传：图片落盘，返回文件名和可访问的 url', async () => {
    const t = newThread();
    const r = await post(`/api/threads/${t}/images`, { images: [img()] });

    expect(r.status).toBe(200);
    expect(r.body.images).toHaveLength(1);
    const { file, url } = r.body.images[0];
    expect(url).toBe(`/api/threads/${t}/files/${file}`);
    expect(ThreadStore.filePath(t, file)).not.toBeNull();
    expect((await fetch(`${base}${url}`)).status).toBe(200);
  });

  test('上传：超过 6 张 / 不是图片 / 对话不存在 都拒绝', async () => {
    const t = newThread();

    const tooMany = await post(`/api/threads/${t}/images`, { images: Array.from({ length: 7 }, () => img()) });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toContain('6');

    const notImage = await post(`/api/threads/${t}/images`, {
      images: [{ name: 'x.txt', data: 'data:text/plain;base64,aGk=', type: 'text/plain', size: 2 }],
    });
    expect(notImage.status).toBe(400);

    expect((await post(`/api/threads/nope/images`, { images: [img()] })).status).toBe(404);
  });

  test('排队带图：队列里存了图片的本地路径，气泡里能看到图', async () => {
    const t = newThread();
    const refs = await upload(t, 2);

    const r = await post(`/api/threads/${t}/queue`, { text: '看这两张图', images: refs });

    expect(r.status).toBe(200);
    const pending = PendingInstructionStore.list()[0]!;
    expect(pending.images).toHaveLength(2);
    expect(pending.images!.every((i) => path.isAbsolute(i.path) && fs.existsSync(i.path))).toBe(true);
    const bubble = ThreadStore.messages(t).find((m) => m.pendingId === pending.id);
    expect(bubble?.images).toHaveLength(2);
  });

  test('排队带图：只有图片没有文字可以；文字图片都没有不行；超过 6 张不行；引用不存在的文件不行', async () => {
    const t = newThread();
    const refs = await upload(t, 1);

    expect((await post(`/api/threads/${t}/queue`, { text: '', images: refs })).status).toBe(200);
    expect((await post(`/api/threads/${t}/queue`, { text: '' })).status).toBe(400);

    const seven = Array.from({ length: 7 }, () => refs[0]);
    expect((await post(`/api/threads/${t}/queue`, { text: 'x', images: seven })).status).toBe(400);

    const ghost = await post(`/api/threads/${t}/queue`, { text: 'x', images: [{ file: 'nope-0.png' }] });
    expect(ghost.status).toBe(400);
  });

  test('撤回：文字和图片一起还给页面，图片文件还在，可以重新发', async () => {
    const t = newThread();
    const refs = await upload(t, 1);
    const queued = await post(`/api/threads/${t}/queue`, { text: '带图指令', images: refs });

    const res = await fetch(`${base}/api/threads/${t}/queue/${queued.body.id}`, { method: 'DELETE' });
    const body = (await res.json()) as any;

    expect(res.status).toBe(200);
    expect(body.text).toBe('带图指令');
    expect(body.images).toHaveLength(1);
    expect(body.images[0].file).toBe(refs[0]!.file);
    expect(body.images[0].url).toContain(refs[0]!.file);

    const again = await post(`/api/threads/${t}/queue`, { text: '改过再发', images: body.images });
    expect(again.status).toBe(200);
  });

  test('回复（AI 在等）超过 6 张图：拒绝，会话仍然在等', async () => {
    const snapshot = await webServer.createFeedbackSession('汇报', 300, { title: 'lim' });
    const emitted: { evt: string; payload: any }[] = [];
    const socket = { emit: (evt: string, payload: any) => emitted.push({ evt, payload }) };

    await (webServer as any).handleFeedbackSubmission(socket, {
      sessionId: snapshot.session_id,
      text: '好多图',
      images: Array.from({ length: 7 }, () => img()),
      timestamp: Date.now(),
    });

    expect(emitted[0]?.evt).toBe('feedback_error');
    expect(emitted[0]?.payload.error).toContain('6');
    expect(webServer.pollFeedback(snapshot.session_id).status).toBe('waiting');
  });

  test('回复时 AI 已经不在等：带图的回复也能转成排队指令，不再丢图', async () => {
    const t = newThread();
    const emitted: { evt: string; payload: any }[] = [];
    const socket = { emit: (evt: string, payload: any) => emitted.push({ evt, payload }) };

    await (webServer as any).handleFeedbackSubmission(socket, {
      sessionId: 'gone',
      threadId: t,
      text: '补一张图',
      images: [img(), img('b.png')],
      timestamp: Date.now(),
    });

    expect(emitted[0]?.evt).toBe('feedback_submitted');
    expect(PendingInstructionStore.list()[0]?.images).toHaveLength(2);
  });

  test('AI 下次汇报时带走排队指令：图片作为真正的图片结果送达', async () => {
    const t = newThread();
    const refs = await upload(t, 1);
    await post(`/api/threads/${t}/queue`, { text: '看图', images: refs });

    // 同一个对话（同一个 title）的下一次汇报才会带走它
    const snapshot = await webServer.createFeedbackSession('汇报', 300, { title: 't' });

    expect(snapshot.status).toBe('completed');
    expect(snapshot.feedback[0]?.text).toContain('看图');
    expect(snapshot.feedback[0]?.images).toHaveLength(1);
    expect(snapshot.feedback[0]?.images?.[0]?.data).toContain(PNG_B64);
  });
});

describe('送达格式', () => {
  const withImage = () => {
    const threadId = ThreadStore.create({ title: 'fmt', titleSource: 'ai' }).id;
    const file = ThreadStore.saveImages(threadId, 'up-x', [img('shot.png')])[0]!;
    const abs = ThreadStore.filePath(threadId, file.file)!;
    return PendingInstructionStore.add('对照这张图', { threadId, images: [{ ...file, path: abs }] });
  };

  test('钩子注入：文字里写出图片的绝对路径，并要求用 Read 工具查看', () => {
    const inst = withImage();

    const text = buildContext([inst]);

    expect(text).toContain('对照这张图');
    expect(text).toContain(inst.images![0]!.path);
    expect(text).toContain('Read');
  });

  test('钩子注入：只有图片没有文字时，也能看出这条指令是图', () => {
    const base = withImage();
    const imageOnly = { ...base, content: '' };

    const text = buildContext([imageOnly]);

    expect(text).toContain('[#1]');
    expect(text).toContain('图片');
    expect(text).toContain(base.images![0]!.path);
  });

  test('check_pending_instructions：返回真正的 image 内容块（纯 base64 + mimeType）', () => {
    const inst = withImage();

    const content = buildPendingToolContent([inst]);

    const text = content.find((c) => c.type === 'text') as { text: string };
    const image = content.find((c) => c.type === 'image') as { data: string; mimeType: string };
    expect(text.text).toContain('PENDING_INSTRUCTIONS_FOUND count=1');
    expect(text.text).toContain('对照这张图');
    expect(image.mimeType).toBe('image/png');
    expect(image.data).toBe(PNG_B64);
  });

  test('图片文件丢了：不报错，文字照常送达', () => {
    const inst = withImage();
    fs.rmSync(inst.images![0]!.path);

    const content = buildPendingToolContent([inst]);

    expect(content.some((c) => c.type === 'image')).toBe(false);
    expect((content[0] as { text: string }).text).toContain('对照这张图');
  });
});
