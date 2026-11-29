/**
 * 输入管道被对方关掉时通知一次。
 *
 * MCP 的 stdio 传输只在「读到数据」时有动静，对方把管道关了它不会有任何反应；
 * 不处理的话，进程会因为别的活动句柄（定时器等）一直活着，成为没人要的残留进程。
 */

import type { Readable } from 'stream';

export function onStdinClosed(stream: Pick<Readable, 'once'>, callback: () => void): void {
  let fired = false;
  const fire = (): void => {
    if (fired) return;
    fired = true;
    callback();
  };
  stream.once('end', fire);
  stream.once('close', fire);
}
