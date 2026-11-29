/**
 * cursor-mcp-chat - 图片处理工具
 * 使用 Jimp 库进行图片处理和优化
 */

import { MCPError, ImageData } from '../types/index.js';
import { logger } from './logger.js';
import { readImageHeader } from './image-header.js';
import { compressWithJimp, readInfoWithJimp, type CompressResult, type ImageInfo, type JimpStatic } from './image-codec.js';
import { ImageDecodeError, isImageWorkerAvailable, runInImageWorker } from './image-job.js';

let jimpPromise: Promise<JimpStatic> | undefined;

/** Jimp 只在真要解码 / 缩放图片时才加载（启动时不付这份内存和时间） */
function loadJimp(): Promise<JimpStatic> {
  jimpPromise ??= import('jimp').then((m) => ((m as unknown as { default?: JimpStatic }).default ?? (m as unknown as JimpStatic)));
  return jimpPromise;
}

/** 超过这个像素数的图片不处理：解码要 4 字节/像素，再多一张图就能吃掉几百 MB 内存（约 6300×6300） */
const MAX_PIXELS = 40_000_000;

const stripDataUrlPrefix = (data: string): string => data.replace(/^data:image\/[^;]+;base64,/, '');

/**
 * 支持的图片格式
 */
const SUPPORTED_FORMATS = ['jpeg', 'jpg', 'png', 'gif', 'webp', 'bmp', 'tiff'];

/**
 * 图片处理器类
 */
export class ImageProcessor {
  private maxFileSize: number;
  private maxWidth: number;
  private maxHeight: number;
  /** 大图解码放到一次性的工作进程里做（编译后的 dist 才有工作进程文件；测试可以传 useWorker: false 强制走主进程） */
  private useWorker: boolean;
  private workerFile: string | undefined;

  constructor(options: {
    maxFileSize?: number;
    maxWidth?: number;
    maxHeight?: number;
    useWorker?: boolean;
    /** 工作进程文件路径（默认是和本文件同目录编译出来的 image-worker.js；测试用） */
    workerFile?: string;
  } = {}) {
    this.maxFileSize = options.maxFileSize || 10 * 1024 * 1024; // 10MB
    this.maxWidth = options.maxWidth || 2048;
    this.maxHeight = options.maxHeight || 2048;
    this.workerFile = options.workerFile;
    this.useWorker = options.useWorker ?? isImageWorkerAvailable(this.workerFile);
  }

  /**
   * 验证图片格式
   */
  validateImageFormat(filename: string, mimeType: string): boolean {
    // 检查文件扩展名
    const ext = filename.toLowerCase().split('.').pop();
    if (!ext || !SUPPORTED_FORMATS.includes(ext)) {
      return false;
    }

    // 检查MIME类型
    const validMimeTypes = [
      'image/jpeg',
      'image/jpg', 
      'image/png',
      'image/gif',
      'image/webp',
      'image/bmp',
      'image/tiff'
    ];

    return validMimeTypes.includes(mimeType.toLowerCase());
  }

  /**
   * 验证图片大小
   */
  validateImageSize(size: number): boolean {
    return size > 0 && size <= this.maxFileSize;
  }

  /**
   * 看一眼这张图的格式和尺寸。
   * PNG / JPEG / GIF 只读文件头（不解码，顺便确认没被截断）；认不出来才用 Jimp 完整解码（同时也是损坏检查）。
   */
  private async inspect(buffer: Buffer): Promise<{
    format: string;
    width: number;
    height: number;
    size: number;
    hasAlpha: boolean;
  }> {
    const header = readImageHeader(buffer);
    if (header) {
      return { format: header.format, width: header.width, height: header.height, size: buffer.length, hasAlpha: header.hasAlpha };
    }
    try {
      const info = await this.decode(buffer, { kind: 'info' });
      return { ...info, size: buffer.length };
    } catch (error) {
      logger.error('获取图片信息失败:', error);
      throw new MCPError('Failed to get image information', 'IMAGE_INFO_ERROR', error);
    }
  }

  /**
   * 从Base64数据中提取图片信息
   */
  async getImageInfoFromBase64(base64Data: string): Promise<{
    format: string;
    width: number;
    height: number;
    size: number;
    hasAlpha: boolean;
  }> {
    return this.inspect(Buffer.from(stripDataUrlPrefix(base64Data), 'base64'));
  }

  /**
   * 真正要解码的活（读不出尺寸的图、超尺寸要缩放的图）：交给一次性的工作进程，主进程既不被卡住、也不会背上解码用掉的几百 MB 内存；
   * 进程起不来（比如用 ts 直接跑）就退回主进程做。图片本身解不开的错误照常抛出，不会重试。
   */
  private async decode(buffer: Buffer, job: { kind: 'info' }): Promise<ImageInfo>;
  private async decode(buffer: Buffer, job: { kind: 'compress'; maxWidth: number; maxHeight: number; quality: number; format: 'jpeg' | 'png' | 'webp' }): Promise<CompressResult>;
  private async decode(buffer: Buffer, job: any): Promise<ImageInfo | CompressResult> {
    if (this.useWorker) {
      try {
        return await runInImageWorker(buffer, job, this.workerFile);
      } catch (error) {
        if (error instanceof ImageDecodeError) throw new Error(error.message);
        logger.warn('图片处理进程不可用，改在主进程处理:', error);
      }
    }
    const Jimp = await loadJimp();
    return job.kind === 'info' ? readInfoWithJimp(Jimp, buffer) : compressWithJimp(Jimp, buffer, job);
  }

  /** 解码一次、缩放、编码一次：缩放后的图直接返回字节，不再回头解码 */
  private async compressBuffer(buffer: Buffer, options: {
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
    format?: 'jpeg' | 'png' | 'webp';
  } = {}): Promise<CompressResult> {
    try {
      const result = await this.decode(buffer, {
        kind: 'compress',
        maxWidth: options.maxWidth ?? this.maxWidth,
        maxHeight: options.maxHeight ?? this.maxHeight,
        quality: options.quality ?? 85,
        format: options.format ?? 'jpeg'
      });
      logger.debug(`图片压缩完成: ${buffer.length} -> ${result.buffer.length} bytes`);
      return result;
    } catch (error) {
      logger.error('图片压缩失败:', error);
      throw new MCPError('Failed to compress image', 'IMAGE_COMPRESSION_ERROR', error);
    }
  }

  /**
   * 压缩图片
   */
  async compressImage(base64Data: string, options: {
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
    format?: 'jpeg' | 'png' | 'webp';
  } = {}): Promise<string> {
    const { buffer, mime } = await this.compressBuffer(Buffer.from(stripDataUrlPrefix(base64Data), 'base64'), options);
    return `data:${mime};base64,${buffer.toString('base64')}`;
  }

  /**
   * 验证和处理图片数据
   */
  async validateAndProcessImage(imageData: ImageData): Promise<ImageData> {
    try {
      // 验证基本信息
      if (!imageData.name || !imageData.data || !imageData.type) {
        throw new MCPError(
          'Invalid image data: missing required fields',
          'INVALID_IMAGE_DATA'
        );
      }

      // 验证格式
      if (!this.validateImageFormat(imageData.name, imageData.type)) {
        throw new MCPError(
          `Unsupported image format: ${imageData.type}`,
          'UNSUPPORTED_FORMAT'
        );
      }

      // 验证大小
      if (!this.validateImageSize(imageData.size)) {
        throw new MCPError(
          `Image size ${imageData.size} exceeds limit ${this.maxFileSize}`,
          'IMAGE_TOO_LARGE'
        );
      }

      // 获取图片详细信息（只读文件头，不解码）
      const buffer = Buffer.from(stripDataUrlPrefix(imageData.data), 'base64');
      // 上面验的是调用方自己报的 size；这里再按真实字节数验一遍，报小数字蒙混不过去
      if (buffer.length === 0) {
        throw new MCPError('Invalid image data: empty', 'INVALID_IMAGE_DATA');
      }
      if (!this.validateImageSize(buffer.length)) {
        throw new MCPError(
          `Image size ${buffer.length} exceeds limit ${this.maxFileSize}`,
          'IMAGE_TOO_LARGE'
        );
      }
      const info = await this.inspect(buffer);

      if (info.width * info.height > MAX_PIXELS) {
        throw new MCPError(
          `Image dimensions ${info.width}x${info.height} too large to process`,
          'IMAGE_TOO_LARGE'
        );
      }

      // 尺寸在限制内：原样放行，不用解码
      if (info.width <= this.maxWidth && info.height <= this.maxHeight) {
        return imageData;
      }

      logger.info(`图片尺寸过大 (${info.width}x${info.height})，正在压缩...`);
      const compressed = await this.compressBuffer(buffer, {
        maxWidth: this.maxWidth,
        maxHeight: this.maxHeight,
        quality: 85
      });

      return {
        ...imageData,
        data: `data:${compressed.mime};base64,${compressed.buffer.toString('base64')}`,
        size: compressed.buffer.length,
        type: compressed.mime
      };
    } catch (error) {
      if (error instanceof MCPError) {
        throw error;
      }

      logger.error('图片验证和处理失败:', error);
      throw new MCPError(
        'Failed to validate and process image',
        'IMAGE_PROCESSING_ERROR',
        error
      );
    }
  }

  /**
   * 批量处理图片
   */
  async processImages(images: ImageData[]): Promise<ImageData[]> {
    const results: ImageData[] = [];
    
    for (let i = 0; i < images.length; i++) {
      try {
        logger.debug(`处理图片 ${i + 1}/${images.length}: ${images[i]?.name}`);
        const processedImage = await this.validateAndProcessImage(images[i]!);
        results.push(processedImage);
      } catch (error) {
        logger.error(`处理图片 ${images[i]?.name} 失败:`, error);
        // 继续处理其他图片，但记录错误
        throw error;
      }
    }
    
    logger.info(`成功处理 ${results.length}/${images.length} 张图片`);
    return results;
  }

  /**
   * 获取图片统计信息
   */
  getImageStats(images: ImageData[]): {
    totalCount: number;
    totalSize: number;
    averageSize: number;
    formats: Record<string, number>;
  } {
    const stats = {
      totalCount: images.length,
      totalSize: 0,
      averageSize: 0,
      formats: {} as Record<string, number>
    };

    for (const image of images) {
      stats.totalSize += image.size;
      
      const format = image.type.split('/')[1] || 'unknown';
      stats.formats[format] = (stats.formats[format] || 0) + 1;
    }

    stats.averageSize = stats.totalCount > 0 ? stats.totalSize / stats.totalCount : 0;

    return stats;
  }
}
