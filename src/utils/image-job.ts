/**
 * 把图片解码 / 缩放交给一次性的工作进程（image-worker.ts）去做。
 *
 * 做法：每单活拉起一个子进程，干完就退出。好处：
 *   - 主进程的事件循环不会被大图卡住（MCP 心跳、网页推送照常）；
 *   - 解码用掉的内存跟着子进程一起还给系统。Jimp 解一张 Retina 截图要吃几百 MB，放在线程里干完这些内存也不会还
 *     （分配器不归还），MCP 主进程会一直背着；放进子进程，主进程的内存根本不会涨。
 * 代价：每次一百多毫秒的启动开销——只有真要解码的图才走到这里（尺寸合规的图只读文件头，见 image-header.ts）。
 */

import fs from 'node:fs';
import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { CompressResult, ImageInfo, ImageJob } from './image-codec.js';

/** 图片本身有问题（解不开）：不用换个地方再试 */
export class ImageDecodeError extends Error {}

/** 子进程没能跑起来 / 中途挂了：调用方可以退回主进程处理 */
export class ImageWorkerError extends Error {}

/** 编译后的工作进程文件。用 ts 直接跑（比如单元测试）时它不存在，调用方就走主进程 */
export const IMAGE_WORKER_FILE = fileURLToPath(new URL('./image-worker.js', import.meta.url));

/** 一单活最多跑多久：超时就杀掉子进程 */
const JOB_TIMEOUT_MS = 60_000;

export function isImageWorkerAvailable(file: string | undefined = IMAGE_WORKER_FILE): boolean {
  return fs.existsSync(file ?? IMAGE_WORKER_FILE);
}

type WorkerReply = { ok: boolean; result?: any; error?: string };

export function runInImageWorker(buffer: Buffer, job: { kind: 'info' }, file?: string): Promise<ImageInfo>;
export function runInImageWorker(buffer: Buffer, job: Exclude<ImageJob, { kind: 'info' }>, file?: string): Promise<CompressResult>;
export function runInImageWorker(buffer: Buffer, job: ImageJob, file: string | undefined = IMAGE_WORKER_FILE): Promise<ImageInfo | CompressResult> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = fork(file ?? IMAGE_WORKER_FILE, [], {
        // 'advanced'：Buffer 直接传，不用转成 base64 / JSON。三个标准流全丢掉：
        // MCP 的 stdout 是协议通道，子进程绝不能往里写东西
        serialization: 'advanced',
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        execArgv: [],
      });
    } catch (error) {
      reject(new ImageWorkerError((error as Error).message));
      return;
    }

    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeAllListeners();
      child.on('error', () => {}); // 收尾阶段的错误不再关心，但不能没人接（会变成未捕获异常）
      if (child.connected) child.disconnect();
      child.kill('SIGKILL');
      settle();
    };
    const timer = setTimeout(() => finish(() => reject(new ImageWorkerError('image worker timeout'))), JOB_TIMEOUT_MS);

    child.once('message', (msg: WorkerReply) => {
      finish(() => {
        if (!msg.ok) return reject(new ImageDecodeError(msg.error || 'image decode failed'));
        const result = msg.result;
        // 经过序列化后 Buffer 变成了 Uint8Array：包回 Buffer
        if (result?.buffer instanceof Uint8Array && !Buffer.isBuffer(result.buffer)) {
          result.buffer = Buffer.from(result.buffer.buffer, result.buffer.byteOffset, result.buffer.byteLength);
        }
        resolve(result);
      });
    });
    child.once('error', (error) => finish(() => reject(new ImageWorkerError(error.message))));
    // 子进程没回话就没了：'disconnect' 一定排在已送达的消息之后；'exit' 可能抢在最后一条消息前面，给它一点缓冲
    child.once('disconnect', () => finish(() => reject(new ImageWorkerError('image worker disconnected'))));
    child.once('exit', (code) => {
      setTimeout(() => finish(() => reject(new ImageWorkerError(`image worker exited (${code})`))), 200).unref();
    });

    child.send({ buffer, job }, (error) => {
      if (error) finish(() => reject(new ImageWorkerError(error.message)));
    });
  });
}
