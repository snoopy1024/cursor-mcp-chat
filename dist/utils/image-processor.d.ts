/**
 * cursor-mcp-chat - 图片处理工具
 * 使用 Jimp 库进行图片处理和优化
 */
import { ImageData } from '../types/index.js';
/**
 * 图片处理器类
 */
export declare class ImageProcessor {
    private maxFileSize;
    private maxWidth;
    private maxHeight;
    /** 大图解码放到一次性的工作进程里做（编译后的 dist 才有工作进程文件；测试可以传 useWorker: false 强制走主进程） */
    private useWorker;
    private workerFile;
    constructor(options?: {
        maxFileSize?: number;
        maxWidth?: number;
        maxHeight?: number;
        useWorker?: boolean;
        /** 工作进程文件路径（默认是和本文件同目录编译出来的 image-worker.js；测试用） */
        workerFile?: string;
    });
    /**
     * 验证图片格式
     */
    validateImageFormat(filename: string, mimeType: string): boolean;
    /**
     * 验证图片大小
     */
    validateImageSize(size: number): boolean;
    /**
     * 看一眼这张图的格式和尺寸。
     * PNG / JPEG / GIF 只读文件头（不解码，顺便确认没被截断）；认不出来才用 Jimp 完整解码（同时也是损坏检查）。
     */
    private inspect;
    /**
     * 从Base64数据中提取图片信息
     */
    getImageInfoFromBase64(base64Data: string): Promise<{
        format: string;
        width: number;
        height: number;
        size: number;
        hasAlpha: boolean;
    }>;
    /**
     * 真正要解码的活（读不出尺寸的图、超尺寸要缩放的图）：交给一次性的工作进程，主进程既不被卡住、也不会背上解码用掉的几百 MB 内存；
     * 进程起不来（比如用 ts 直接跑）就退回主进程做。图片本身解不开的错误照常抛出，不会重试。
     */
    private decode;
    /** 解码一次、缩放、编码一次：缩放后的图直接返回字节，不再回头解码 */
    private compressBuffer;
    /**
     * 压缩图片
     */
    compressImage(base64Data: string, options?: {
        maxWidth?: number;
        maxHeight?: number;
        quality?: number;
        format?: 'jpeg' | 'png' | 'webp';
    }): Promise<string>;
    /**
     * 验证和处理图片数据
     */
    validateAndProcessImage(imageData: ImageData): Promise<ImageData>;
    /**
     * 批量处理图片
     */
    processImages(images: ImageData[]): Promise<ImageData[]>;
    /**
     * 获取图片统计信息
     */
    getImageStats(images: ImageData[]): {
        totalCount: number;
        totalSize: number;
        averageSize: number;
        formats: Record<string, number>;
    };
}
