// 钩子路由：判断“这次工具调用属于哪个网页对话”，避免把 A 项目的指令注入到 B 项目的 AI 里。
//
// 来源（按优先级）：
//   0. 线程上记着的 Cursor 对话 ID（claim-hook 认领的）
//   1. 学到的路由：AI 调 collect_feedback 时，钩子同时看到 Cursor 对话 ID 和它传的 title，记下对应关系
//   2. 退路：工作区目录名 == 网页对话标题（规则里要求 AI 把项目名当 title）
// 两者都对不上就不注入——指令留在队列里，等 AI 下次汇报/检查时照常取走，宁可慢也不串线。

import fs from 'fs';
import path from 'path';
import { getDataDir } from '../utils/data-dir.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import type { HookPayload } from './hook-io.js';

const MAX_ROUTES = 50;

interface Route {
  threadId: string;
  ts: number;
}
type Routes = Record<string, Route>;

function routesFile(): string {
  return path.join(getDataDir(), 'hook-routes.json');
}

function readRoutes(): Routes {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(routesFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Routes) : {};
  } catch {
    return {};
  }
}

function writeRoutes(routes: Routes): void {
  const fp = routesFile();
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(routes), 'utf8');
  fs.renameSync(tmp, fp);
}

export function toolNameOf(payload: HookPayload): string {
  const name = payload['tool_name'];
  return typeof name === 'string' ? name : '';
}

/** 是不是反馈收集器自己的工具：它们自己会送达排队指令，钩子不重复处理 */
export function isFeedbackTool(name: string): boolean {
  return /collect_feedback|wait_feedback|poll_feedback|check_pending_instructions/.test(name);
}

/** tool_input 可能是对象，也可能是 JSON 字符串 */
function toolInputOf(payload: HookPayload): Record<string, unknown> {
  const raw = payload['tool_input'];
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      /* 不是 JSON */
    }
  }
  return {};
}

function conversationOf(payload: HookPayload): string {
  const id = payload['conversation_id'];
  return typeof id === 'string' ? id : '';
}

/** 看到 collect_feedback 调用时，记住「这个 Cursor 对话 ↔ 这个网页对话」 */
export function learnRoute(payload: HookPayload): void {
  const conversationId = conversationOf(payload);
  if (!conversationId || !/collect_feedback/.test(toolNameOf(payload))) return;

  const input = toolInputOf(payload);
  const title = input['title'] ?? input['project'];
  if (typeof title !== 'string' || !title.trim()) return;

  const thread = ThreadStore.findByTitle(title);
  if (!thread) return;

  const routes = readRoutes();
  routes[conversationId] = { threadId: thread.id, ts: Date.now() };
  const kept = Object.entries(routes)
    .sort((a, b) => b[1].ts - a[1].ts)
    .slice(0, MAX_ROUTES);
  writeRoutes(Object.fromEntries(kept));
}

/**
 * 严格版：只认「认领 / 学到的」对应关系，不用目录名猜。
 * 给会自动提交消息的钩子（stop）用：猜错了就是往别的项目的对话里塞话，宁可不动。
 */
export function resolveConversationThread(payload: HookPayload): ReturnType<typeof ThreadStore.get> {
  const conversationId = conversationOf(payload);
  if (!conversationId) return undefined;
  const bound = ThreadStore.findByConversation(conversationId);
  if (bound) return bound;
  const routed = readRoutes()[conversationId];
  return routed ? ThreadStore.get(routed.threadId) : undefined;
}

/** 这次工具调用属于哪些网页对话 */
export function resolveThreadIds(payload: HookPayload): string[] {
  const conversationId = conversationOf(payload);
  // 1. 线程已经绑定了这个 Cursor 对话（认领成功过）：最准
  const bound = conversationId ? ThreadStore.findByConversation(conversationId) : undefined;
  if (bound) return [bound.id];
  // 2. 以前学到的对应关系
  const routed = conversationId ? readRoutes()[conversationId] : undefined;
  if (routed && ThreadStore.get(routed.threadId)) return [routed.threadId];

  const roots = payload['workspace_roots'];
  if (!Array.isArray(roots)) return [];
  const names = roots
    .filter((r): r is string => typeof r === 'string')
    .map((r) => path.basename(r).trim().toLowerCase())
    .filter(Boolean);
  if (!names.length) return [];
  return ThreadStore.list()
    .filter((t) => names.includes(t.title.trim().toLowerCase()))
    .map((t) => t.id);
}
