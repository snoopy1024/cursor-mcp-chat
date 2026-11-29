/**
 * 用 Jimp 真正解码 / 缩放图片的那一小块逻辑。
 *
 * Jimp 是纯 JS 实现，解码一张大图要几百毫秒到一两秒，还会占几百 MB 内存，在主进程里做会把事件循环卡住
 * （MCP 心跳、网页推送都得等）。所以这里只放“拿到 Jimp 就能跑”的纯函数：
 * 主进程退路和 image-worker.ts（工作进程）共用同一份，不会出现两套行为。
 */

import type JimpType from 'jimp';

export type JimpStatic = typeof JimpType;

export interface ImageInfo {
  format: string;
  width: number;
  height: number;
  hasAlpha: boolean;
}

export interface CompressOptions {
  maxWidth: number;
  maxHeight: number;
  quality: number;
  format: 'jpeg' | 'png' | 'webp';
}

/** 交给工作进程的活：只读尺寸，或者缩放 + 重新编码 */
export type ImageJob = { kind: 'info' } | ({ kind: 'compress' } & CompressOptions);

export interface CompressResult {
  buffer: Buffer;
  mime: string;
}

/** 完整解码一遍，读出格式和尺寸（同时也是对图片是否损坏的检查） */
export async function readInfoWithJimp(Jimp: JimpStatic, buffer: Buffer): Promise<ImageInfo> {
  const image = await Jimp.read(buffer);
  return {
    format: image.getMIME().split('/')[1] || 'unknown',
    width: image.getWidth(),
    height: image.getHeight(),
    hasAlpha: image.hasAlpha()
  };
}

/** 解码一次、按比例缩到限制内、编码一次 */
export async function compressWithJimp(Jimp: JimpStatic, buffer: Buffer, options: CompressOptions): Promise<CompressResult> {
  let image = await Jimp.read(buffer);

  const originalWidth = image.getWidth();
  const originalHeight = image.getHeight();

  if (originalWidth > options.maxWidth || originalHeight > options.maxHeight) {
    // 计算缩放比例，保持宽高比
    const ratio = Math.min(options.maxWidth / originalWidth, options.maxHeight / originalHeight);
    image = image.resize(Math.floor(originalWidth * ratio), Math.floor(originalHeight * ratio));
  }

  image = image.quality(options.quality);

  // Jimp 不支持输出 WebP，除 PNG 外一律输出 JPEG
  const mime = options.format === 'png' ? Jimp.MIME_PNG : Jimp.MIME_JPEG;
  return { buffer: await image.getBufferAsync(mime), mime };
}
