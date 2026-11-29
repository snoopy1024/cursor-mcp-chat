/**
 * `cursor-mcp-chat status` / `stop`：查看 / 关闭聊天页后台服务。
 */

import type { Config } from '../types/index.js';
import { readDaemonFile } from './daemon-file.js';
import { callDaemon } from './http-client.js';
import { probeInstance } from './probe.js';
import { INTERNAL_PREFIX, type DaemonStatus, type ShutdownResponse } from './protocol.js';

const LEGACY_HINT = '这是旧版（网页服务嵌在某个 Cursor 窗口的 MCP 进程里）。完全退出并重新打开 Cursor 后，它会被后台服务取代。';

/** 找不到可以操作的后台服务：message 说明原因；stopped 表示「没有东西需要关」（本来就没在运行） */
interface NotLocated {
  message: string;
  stopped: boolean;
}

/** 端口上有后台服务时给出能访问它的连接信息；没有就返回说明文字 */
async function locate(config: Config): Promise<{ port: number; token: string } | NotLocated> {
  const info = await probeInstance(config.webPort);
  if (!info) {
    return { stopped: true, message: `端口 ${config.webPort} 上没有 cursor-mcp-chat：后台服务没有运行（有 AI 用到聊天页时会自动拉起）。` };
  }
  if (info.role !== 'daemon') {
    return { stopped: false, message: `端口 ${config.webPort} 上是 cursor-mcp-chat v${info.version}。${LEGACY_HINT}` };
  }
  const file = readDaemonFile();
  if (!file || file.port !== config.webPort) {
    return {
      stopped: false,
      message: `端口 ${config.webPort} 上的后台服务（PID ${info.pid ?? '?'}）没有登记在当前数据目录里，拿不到访问令牌；可能是用别的数据目录启动的。`
    };
  }
  return { port: file.port, token: file.token };
}

export async function printDaemonStatus(config: Config): Promise<void> {
  const target = await locate(config);
  if ('message' in target) {
    console.log(target.message);
    return;
  }
  const res = await callDaemon<DaemonStatus>(target, 'GET', `${INTERNAL_PREFIX}/status`, undefined, { timeoutMs: 5000 });
  const s = res.body;
  if (!s) {
    console.log('后台服务没有给出状态（它可能刚好在退出）。');
    return;
  }
  console.log(`后台服务运行中：http://localhost:${s.port}`);
  console.log(`  PID：${s.pid}    版本：${s.version}    构建：${s.buildId}`);
  console.log(`  已运行：${s.uptimeSeconds} 秒`);
  console.log(`  正在等回复的会话：${s.waitingSessions}    打开着的聊天页：${s.pageClients}`);
}

/**
 * @param force 默认有对话在等回复时拒绝关闭（免得把正在等的回复弄丢）；force 无视它
 * @returns 是否已关闭（或本来就没在运行）
 */
export async function stopDaemon(config: Config, force = false): Promise<boolean> {
  const target = await locate(config);
  if ('message' in target) {
    console.log(target.message);
    return target.stopped;
  }
  const res = await callDaemon<ShutdownResponse>(target, 'POST', `${INTERNAL_PREFIX}/shutdown`, force ? { force: true } : {}, { timeoutMs: 5000 });
  if (res.body?.ok) {
    console.log('已通知后台服务退出。AI 下次调用聊天页工具时会自动重新拉起。');
    return true;
  }
  if (res.body?.reason === 'busy') {
    console.log(`现在有 ${res.body.waitingSessions ?? '若干'} 个对话正在等回复，关掉会丢失它们。确定要关请加 --force。`);
  } else {
    console.log('后台服务拒绝了关闭请求。');
  }
  return false;
}
