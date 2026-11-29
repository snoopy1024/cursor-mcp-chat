/**
 * 探测某个端口上是不是本应用的实例（GET /api/version）。
 *
 * 只认「答得上来、并且 app 字段是本应用」的：占着端口但不回话的算「没人」，别的程序的回答也算「没人」。
 */
import type { InstanceInfo } from './protocol.js';
export declare function probeInstance(port: number, timeoutMs?: number, host?: string): Promise<InstanceInfo | undefined>;
