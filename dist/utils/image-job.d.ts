/**
 * 把图片解码 / 缩放交给一次性的工作进程（image-worker.ts）去做。
 *
 * 做法：每单活拉起一个子进程，干完就退出。好处：
 *   - 主进程的事件循环不会被大图卡住（MCP 心跳、网页推送照常）；
 *   - 解码用掉的内存跟着子进程一起还给系统。Jimp 解一张 Retina 截图要吃几百 MB，放在线程里干完这些内存也不会还
 *     （分配器不归还），MCP 主进程会一直背着；放进子进程，主进程的内存根本不会涨。
 * 代价：每次一百多毫秒的启动开销——只有真要解码的图才走到这里（尺寸合规的图只读文件头，见 image-header.ts）。
 */
import type { CompressResult, ImageInfo, ImageJob } from './image-codec.js';
/** 图片本身有问题（解不开）：不用换个地方再试 */
export declare class ImageDecodeError extends Error {
}
/** 子进程没能跑起来 / 中途挂了：调用方可以退回主进程处理 */
export declare class ImageWorkerError extends Error {
}
/** 编译后的工作进程文件。用 ts 直接跑（比如单元测试）时它不存在，调用方就走主进程 */
export declare const IMAGE_WORKER_FILE: string;
export declare function isImageWorkerAvailable(file?: string | undefined): boolean;
export declare function runInImageWorker(buffer: Buffer, job: {
    kind: 'info';
}, file?: string): Promise<ImageInfo>;
export declare function runInImageWorker(buffer: Buffer, job: Exclude<ImageJob, {
    kind: 'info';
}>, file?: string): Promise<CompressResult>;
