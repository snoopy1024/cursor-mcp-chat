/**
 * 图片解码 / 缩放的工作进程入口（由 image-job.ts 按需拉起，干完一单就退出）
 *
 * 在这里解码，MCP 主进程既不会被大图卡住，也不会留下内存：Jimp 解一张 Retina 截图要吃几百 MB，
 * 放在线程里干完，这些内存也不会还给系统（分配器不归还），只有整个进程退出才会一次性还干净。
 *
 * 通信：父进程用 IPC 发来 { buffer, job }，这里回 { ok, result } 或 { ok: false, error }，然后退出。
 */

import Jimp from 'jimp';
import { compressWithJimp, readInfoWithJimp, type ImageJob } from './image-codec.js';

interface WorkerInput {
  buffer: Uint8Array;
  job: ImageJob;
}

async function run({ buffer: bytes, job }: WorkerInput): Promise<unknown> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (job.kind === 'info') return readInfoWithJimp(Jimp, buffer);
  return compressWithJimp(Jimp, buffer, job);
}

function reply(message: unknown): void {
  // 回完立刻退出：process.send 的回调在数据交给系统后触发（返回 false 只是说通道暂时堵了，数据照样会送出）
  if (!process.send) process.exit(0);
  process.send(message, undefined, undefined, () => process.exit(0));
}

// 父进程没了（崩溃 / 被杀）：不留孤儿进程
process.once('disconnect', () => process.exit(1));

process.once('message', (input: WorkerInput) => {
  run(input).then(
    (result) => reply({ ok: true, result }),
    (error: unknown) => reply({ ok: false, error: error instanceof Error ? error.message : String(error) })
  );
});
