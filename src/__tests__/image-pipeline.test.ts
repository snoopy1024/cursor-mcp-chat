/**
 * 图片处理的性能约束：
 *   - 尺寸在限制内的图只读文件头，不解码（解码一张大图要几百毫秒 + 几十 MB）
 *   - 超尺寸的图只解码一次
 *   - 像素多得离谱的图直接拒绝，不去解码
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import Jimp from 'jimp';
import { ImageProcessor } from '../utils/image-processor.js';
import { readImageHeader } from '../utils/image-header.js';
import { ImageDecodeError, ImageWorkerError, runInImageWorker } from '../utils/image-job.js';
import { ImageData, MCPError } from '../types/index.js';

const png = async (w: number, h: number): Promise<Buffer> => new Jimp(w, h, 0x336699ff).getBufferAsync(Jimp.MIME_PNG);
const jpeg = async (w: number, h: number): Promise<Buffer> => new Jimp(w, h, 0x336699ff).getBufferAsync(Jimp.MIME_JPEG);

const toImage = (buf: Buffer, name: string, type: string): ImageData => ({
  name,
  type,
  size: buf.length,
  data: `data:${type};base64,${buf.toString('base64')}`,
});

/** 手工拼一个只有文件头的 PNG（IHDR + IEND）：声明很大的尺寸，但没有像素数据 */
function fakeHugePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = 8; // 位深
  ihdr[17] = 6; // RGBA
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, iend]);
}

describe('readImageHeader：只读文件头', () => {
  test('PNG：宽高和透明通道', async () => {
    expect(readImageHeader(await png(40, 30))).toMatchObject({ format: 'png', width: 40, height: 30, hasAlpha: true });
  });

  test('JPEG：宽高', async () => {
    expect(readImageHeader(await jpeg(50, 20))).toMatchObject({ format: 'jpeg', width: 50, height: 20, hasAlpha: false });
  });

  test('GIF：宽高', () => {
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    expect(readImageHeader(gif)).toMatchObject({ format: 'gif', width: 1, height: 1 });
  });

  test('传了一半的文件（被截断）：认作不可信', async () => {
    const full = await png(80, 60);
    expect(readImageHeader(full.subarray(0, full.length - 20))).toBeUndefined();
    const jpg = await jpeg(80, 60);
    expect(readImageHeader(jpg.subarray(0, jpg.length - 20))).toBeUndefined();
  });

  test('不是图片 / 太短：undefined（交给完整解码去判断）', () => {
    expect(readImageHeader(Buffer.from('hello world, definitely not an image'))).toBeUndefined();
    expect(readImageHeader(Buffer.alloc(0))).toBeUndefined();
    expect(readImageHeader(Buffer.from([0xff, 0xd8]))).toBeUndefined();
  });
});

describe('ImageProcessor：尽量少解码', () => {
  // 限制调小：jest 里 Jimp 解码 / 缩放大图很慢，用小图验证同样的逻辑
  const processor = new ImageProcessor({ maxFileSize: 10 * 1024 * 1024, maxWidth: 100, maxHeight: 100 });
  let readSpy: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    readSpy = jest.spyOn(Jimp, 'read');
  });
  afterEach(() => {
    readSpy.mockRestore();
  });

  test('尺寸在限制内：原样放行，一次解码都没有', async () => {
    const input = toImage(await png(80, 60), 'small.png', 'image/png');
    const out = await processor.processImages([input]);
    expect(out[0]).toBe(input);
    expect(readSpy).not.toHaveBeenCalled();
  });

  test('超尺寸：缩到限制内，只解码一次', async () => {
    const input = toImage(await png(300, 150), 'big.png', 'image/png');
    const out = await processor.processImages([input]);
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(out[0]!.type).toBe('image/jpeg');
    const outBuf = Buffer.from(out[0]!.data.replace(/^data:[^;]+;base64,/, ''), 'base64');
    expect(out[0]!.size).toBe(outBuf.length);
    const header = readImageHeader(outBuf)!;
    expect(header.format).toBe('jpeg');
    expect(header.width).toBeLessThanOrEqual(100);
    expect(header.height).toBeLessThanOrEqual(100);
    expect(header.width / header.height).toBeCloseTo(2, 1); // 宽高比不变
  });

  test('像素多得离谱：直接拒绝，不去解码', async () => {
    const input = toImage(fakeHugePng(20000, 20000), 'huge.png', 'image/png');
    await expect(processor.processImages([input])).rejects.toThrow(MCPError);
    await expect(processor.processImages([input])).rejects.toThrow('too large');
    expect(readSpy).not.toHaveBeenCalled();
  });

  test('调用方谎报 size：按真实字节数照样拦住', async () => {
    const tiny = new ImageProcessor({ maxFileSize: 100, maxWidth: 100, maxHeight: 100 });
    const real = await png(80, 60); // 远大于 100 字节
    const input = { ...toImage(real, 'liar.png', 'image/png'), size: 50 };
    await expect(tiny.processImages([input])).rejects.toThrow('exceeds limit');
    expect(readSpy).not.toHaveBeenCalled();
  });

  test('文件头认不出来的（比如截断的 PNG）：退回完整解码，由解码判断好坏', async () => {
    const full = await png(80, 60);
    const truncated = toImage(full.subarray(0, full.length - 20), 'cut.png', 'image/png');
    // 不论解码器宽容还是报错，都必须走过一次完整解码
    await processor.processImages([truncated]).catch(() => undefined);
    expect(readSpy).toHaveBeenCalled();
  });
});

// 工作进程是编译后的文件（dist/utils/image-worker.js）：先 npm run build 才有，没有就跳过这组
const builtWorker = path.resolve('dist/utils/image-worker.js');
const workerTest = fs.existsSync(builtWorker) ? test : test.skip;

describe('图片解码放进工作进程', () => {
  workerTest('只读尺寸：子进程里解码，结果传回来', async () => {
    const info = await runInImageWorker(await png(40, 30), { kind: 'info' }, builtWorker);
    expect(info).toMatchObject({ format: 'png', width: 40, height: 30 });
  });

  workerTest('缩放：返回的是 Buffer，尺寸被缩到限制内', async () => {
    const out = await runInImageWorker(await png(300, 150), { kind: 'compress', maxWidth: 100, maxHeight: 100, quality: 85, format: 'jpeg' }, builtWorker);
    expect(Buffer.isBuffer(out.buffer)).toBe(true);
    expect(out.mime).toBe('image/jpeg');
    expect(readImageHeader(out.buffer)).toMatchObject({ format: 'jpeg', width: 100, height: 50 });
  });

  workerTest('图片本身解不开：抛 ImageDecodeError（不会白白再在主进程重试）', async () => {
    await expect(runInImageWorker(Buffer.from('not an image at all'), { kind: 'info' }, builtWorker)).rejects.toBeInstanceOf(ImageDecodeError);
  });

  workerTest('ImageProcessor 走工作进程：超尺寸的图被缩小，事件循环不被卡住', async () => {
    const processor = new ImageProcessor({ maxFileSize: 10 * 1024 * 1024, maxWidth: 100, maxHeight: 100, useWorker: true, workerFile: builtWorker });
    const readSpy = jest.spyOn(Jimp, 'read');
    try {
      const out = await processor.processImages([toImage(await png(300, 150), 'big.png', 'image/png')]);
      expect(readSpy).not.toHaveBeenCalled(); // 主进程没有解码
      expect(readImageHeader(Buffer.from(out[0]!.data.replace(/^data:[^;]+;base64,/, ''), 'base64'))).toMatchObject({ width: 100, height: 50 });
    } finally {
      readSpy.mockRestore();
    }
  });

  test('进程文件不存在：抛 ImageWorkerError，调用方据此退回主进程', async () => {
    await expect(runInImageWorker(Buffer.from('x'), { kind: 'info' }, '/nonexistent/image-worker.js')).rejects.toBeInstanceOf(ImageWorkerError);
  });

  test('工作进程不可用时 ImageProcessor 仍能处理（退回主进程）', async () => {
    const processor = new ImageProcessor({ maxFileSize: 10 * 1024 * 1024, maxWidth: 100, maxHeight: 100, useWorker: true, workerFile: '/nonexistent/image-worker.js' });
    const out = await processor.processImages([toImage(await png(300, 150), 'big.png', 'image/png')]);
    expect(readImageHeader(Buffer.from(out[0]!.data.replace(/^data:[^;]+;base64,/, ''), 'base64'))).toMatchObject({ width: 100, height: 50 });
  });
});
