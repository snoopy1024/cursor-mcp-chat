import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { HubService } from '../server/hub/hub-service.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { ConversationClaims, claimKey } from '../utils/conversation-claims.js';
import { lookupChatName } from '../utils/cursor-chat.js';
import { claimConversation, toolArgsOf } from '../hooks/claim-hook.js';
import { resolveThreadIds } from '../hooks/route-map.js';

const CONV_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CONV_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-title-test-'));
  process.env['MCP_FEEDBACK_DATA_DIR'] = path.join(tmp, 'data');
});
afterEach(() => {
  delete process.env['MCP_FEEDBACK_CURSOR_DB'];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const hasSqliteCli = ((): boolean => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

/** 造一个长得像 Cursor 状态库的小数据库 */
function makeCursorDb(rows: Record<string, unknown>): string {
  const db = path.join(tmp, 'state.vscdb');
  const inserts = Object.entries(rows)
    .map(([id, v]) => `insert into cursorDiskKV values ('composerData:${id}', '${JSON.stringify(v).replace(/'/g, "''")}');`)
    .join('\n');
  execFileSync('sqlite3', [db, `create table cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);\n${inserts}`]);
  return db;
}

describe('读取 Cursor 对话标题', () => {
  const itDb = hasSqliteCli ? test : test.skip;

  itDb('按对话 ID 取出 name；没有名字 / 没有这个对话 / ID 不合法都返回 undefined', async () => {
    const db = makeCursorDb({ [CONV_A]: { name: '  项目 概览  ' }, [CONV_B]: { name: '' } });
    expect(await lookupChatName(CONV_A, db)).toBe('项目 概览');
    expect(await lookupChatName(CONV_B, db)).toBeUndefined();
    expect(await lookupChatName('33333333-cccc-4ccc-8ccc-cccccccccccc', db)).toBeUndefined();
    expect(await lookupChatName("x'; drop table cursorDiskKV; --", db)).toBeUndefined();
  });

  test('数据库不存在时安静地返回 undefined', async () => {
    expect(await lookupChatName(CONV_A, path.join(tmp, 'nope.vscdb'))).toBeUndefined();
  });
});

describe('对话认领', () => {
  test('参数指纹与键顺序、首尾空白无关', () => {
    expect(claimKey({ title: ' T ', work_summary: 'x' })).toBe(claimKey({ work_summary: 'x', title: 'T' }));
    expect(claimKey({ title: 'T', work_summary: 'x' })).not.toBe(claimKey({ title: 'T', work_summary: 'y' }));
  });

  test('精确匹配，取走即删除', () => {
    const k = claimKey({ title: 'T', work_summary: 'x' });
    ConversationClaims.put(k, { conversationId: CONV_A, chatName: 'A 对话' });
    expect(ConversationClaims.take(k)).toEqual({ conversationId: CONV_A, chatName: 'A 对话' });
    expect(ConversationClaims.take(k)).toBeUndefined();
  });

  test('同时有两个对话汇报：各取各的，不串', () => {
    const ka = claimKey({ title: 'T', work_summary: '.' });
    const kb = claimKey({ title: 'T', work_summary: '..' });
    ConversationClaims.put(ka, { conversationId: CONV_A });
    ConversationClaims.put(kb, { conversationId: CONV_B });
    expect(ConversationClaims.take(kb)?.conversationId).toBe(CONV_B);
    expect(ConversationClaims.take(ka)?.conversationId).toBe(CONV_A);
  });

  test('指纹对不上：只有一个新鲜认领时采信，有歧义时不猜', () => {
    ConversationClaims.put('aaaaaaaaaaaaaaaa', { conversationId: CONV_A });
    expect(ConversationClaims.take('zzzzzzzzzzzzzzzz')?.conversationId).toBe(CONV_A);

    ConversationClaims.put('aaaaaaaaaaaaaaaa', { conversationId: CONV_A });
    ConversationClaims.put('bbbbbbbbbbbbbbbb', { conversationId: CONV_B });
    expect(ConversationClaims.take('zzzzzzzzzzzzzzzz')).toBeUndefined();
  });

  test('过期的认领不采信', () => {
    const dir = path.join(process.env['MCP_FEEDBACK_DATA_DIR']!, 'claims');
    fs.mkdirSync(dir, { recursive: true });
    const k = claimKey({ title: 'T' });
    fs.writeFileSync(
      path.join(dir, `${k}-1-abc.json`),
      JSON.stringify({ key: k, ts: Date.now() - 60_000, claim: { conversationId: CONV_A } })
    );
    expect(ConversationClaims.take(k)).toBeUndefined();
  });
});

describe('钩子：认领当前对话', () => {
  const itDb = hasSqliteCli ? test : test.skip;

  itDb('collect_feedback 调用前写入认领（带 Cursor 对话标题），服务端用同样的参数取走', async () => {
    process.env['MCP_FEEDBACK_CURSOR_DB'] = makeCursorDb({ [CONV_A]: { name: 'Project overview' } });
    const args = { title: 'cursor-feedback', work_summary: '汇报' };
    const ok = await claimConversation({
      hook_event_name: 'beforeMCPExecution',
      tool_name: 'collect_feedback',
      conversation_id: CONV_A,
      tool_input: JSON.stringify(args), // Cursor 传的是 JSON 字符串
    });
    expect(ok).toBe(true);
    expect(ConversationClaims.take(claimKey(args))).toEqual({ conversationId: CONV_A, chatName: 'Project overview' });
  });

  test('别的工具、缺对话 ID、参数不是 JSON：都不认领', async () => {
    expect(await claimConversation({ tool_name: 'wait_feedback', conversation_id: CONV_A, tool_input: '{}' })).toBe(false);
    expect(await claimConversation({ tool_name: 'collect_feedback', tool_input: '{}' })).toBe(false);
    expect(await claimConversation({ tool_name: 'collect_feedback', conversation_id: CONV_A, tool_input: 'oops' })).toBe(false);
    expect(toolArgsOf({ tool_input: { a: 1 } })).toEqual({ a: 1 });
  });
});

describe('线程按 Cursor 对话归并', () => {
  const emit = (): void => undefined;
  const hub = (): HubService => new HubService(emit, 'proc-1');
  const attach = (h: HubService, p: { conv?: string; chat?: string; title?: string; text?: string; standby?: boolean }) =>
    h.attachSession({
      sessionId: `s_${Math.random().toString(36).slice(2)}`,
      workSummary: p.text ?? '汇报',
      title: p.title,
      standby: p.standby ?? false,
      conversationId: p.conv,
      chatName: p.chat,
    });

  test('线程标题用 Cursor 里的对话名，AI 的 title 留作备用', () => {
    const t = attach(hub(), { conv: CONV_A, chat: 'Project overview', title: 'cursor-feedback' });
    expect(t.title).toBe('Project overview');
    expect(t.titleSource).toBe('cursor');
    expect(t.aiTitle).toBe('cursor-feedback');
    expect(t.conversationId).toBe(CONV_A);
  });

  test('同一个对话多次汇报归到同一个线程，续等（没带 title）也一样', () => {
    const h = hub();
    const first = attach(h, { conv: CONV_A, chat: 'Project overview', title: 'cursor-feedback' });
    const again = attach(h, { conv: CONV_A, chat: 'Project overview', text: '.', standby: true });
    expect(again.id).toBe(first.id);
    expect(ThreadStore.list()).toHaveLength(1);
  });

  test('同名 title 的两个不同对话各自独立（并行显示）', () => {
    const h = hub();
    const a = attach(h, { conv: CONV_A, chat: '对话 A', title: 'cursor-feedback' });
    const b = attach(h, { conv: CONV_B, chat: '对话 B', title: 'cursor-feedback' });
    expect(a.id).not.toBe(b.id);
    expect(ThreadStore.list().map((t) => t.title).sort()).toEqual(['对话 A', '对话 B']);
  });

  test('已有的老线程（只有 AI title）被第一个带对话 ID 的汇报认领，历史消息保留', () => {
    const h = hub();
    const old = attach(h, { title: 'cursor-feedback', text: '老汇报' });
    const claimed = attach(h, { conv: CONV_A, chat: 'Project overview', title: 'cursor-feedback', text: '新汇报' });
    expect(claimed.id).toBe(old.id);
    expect(claimed.title).toBe('Project overview');
    expect(ThreadStore.messages(old.id).map((m) => m.text)).toEqual(['老汇报', '新汇报']);

    // 第二个对话不能再认领这个已经绑定的线程
    const other = attach(h, { conv: CONV_B, chat: '另一个', title: 'cursor-feedback' });
    expect(other.id).not.toBe(old.id);
  });

  test('对话在 Cursor 里被改名：线程标题跟着改', () => {
    const h = hub();
    const t = attach(h, { conv: CONV_A, chat: '旧名字', title: 'p' });
    const renamed = attach(h, { conv: CONV_A, chat: '新名字', title: 'p' });
    expect(renamed.id).toBe(t.id);
    expect(renamed.title).toBe('新名字');
  });

  test('没有认领信息（没装钩子）时仍按 AI 的 title 归并，哪怕线程已经改用 Cursor 名字显示', () => {
    const h = hub();
    const t = attach(h, { conv: CONV_A, chat: 'Project overview', title: 'cursor-feedback' });
    const viaTitle = attach(h, { title: 'cursor-feedback' });
    expect(viaTitle.id).toBe(t.id);
  });

  test('拿不到 Cursor 对话名时，标题退回 AI 传的 title，对话 ID 照样绑定', () => {
    const t = attach(hub(), { conv: CONV_A, title: 'cursor-feedback' });
    expect(t.title).toBe('cursor-feedback');
    expect(t.titleSource).toBe('ai');
    expect(t.conversationId).toBe(CONV_A);
  });

  test('钩子路由优先用线程上绑定的对话 ID', () => {
    const h = hub();
    const a = attach(h, { conv: CONV_A, chat: '对话 A', title: 'x' });
    attach(h, { conv: CONV_B, chat: '对话 B', title: 'x' });
    expect(resolveThreadIds({ conversation_id: CONV_A, workspace_roots: ['/whatever/other'] })).toEqual([a.id]);
  });
});
