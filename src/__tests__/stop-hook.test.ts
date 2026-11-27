import fs from 'fs';
import os from 'os';
import path from 'path';
import { HubService } from '../server/hub/hub-service.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';
import { resumeFor, toolPrefixFromArgs } from '../hooks/stop-hook.js';

// 对话、队列、钩子路由都会落盘：每个用例用独立临时目录
beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-stop-test-'));
});

const hub = (): HubService => new HubService(() => undefined, 'test-process');
const stopPayload = (conversationId: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: 'stop',
  status: 'completed',
  loop_count: 0,
  conversation_id: conversationId,
  workspace_roots: ['/Users/k/Downloads/cursor-feedback'],
  ...extra
});

describe('stop 钩子（读真实对话数据）', () => {
  test('对话还在等：叫 AI 回去 wait_feedback，带真实会话 ID', () => {
    hub().attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });

    const out = resumeFor(stopPayload('conv-1'));

    expect(out?.followup_message).toContain('sess-A');
    expect(out?.followup_message).toContain('wait_feedback');
  });

  test('另一个 Cursor 对话结束时，不会被叫回到别的对话的会话上（严格按对话 ID，不靠目录名猜）', () => {
    hub().attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });

    expect(resumeFor(stopPayload('conv-OTHER'))).toBeNull();
  });

  test('用户点了停止（aborted）：不叫', () => {
    hub().attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });

    expect(resumeFor(stopPayload('conv-1', { status: 'aborted' }))).toBeNull();
  });

  test('等待超过熔断线：不叫', () => {
    const h = hub();
    const thread = h.attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });
    ThreadStore.update(thread.id, { statusSince: Date.now() - 2 * 60 * 60 * 1000 });

    expect(resumeFor(stopPayload('conv-1'))).toBeNull();
  });

  test('用户回复了、AI 没取到就结束：把回复原文交给它；AI 取到后（打了标记）就不再叫', () => {
    const h = hub();
    const thread = h.attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });
    h.recordUserReply({ threadId: thread.id, sessionId: 'sess-A', text: '再改一下标题' });

    expect(resumeFor(stopPayload('conv-1'))?.followup_message).toContain('再改一下标题');

    h.recordReplyDelivered(thread.id, 'sess-A');

    expect(resumeFor(stopPayload('conv-1'))).toBeNull();
  });

  test('AI 工作期间用户排了指令、还没取走：叫它去取', () => {
    const h = hub();
    const thread = h.attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });
    h.recordUserReply({ threadId: thread.id, sessionId: 'sess-A', text: '先这样' });
    h.recordReplyDelivered(thread.id, 'sess-A');
    PendingInstructionStore.add('顺便把按钮改成蓝色', { threadId: thread.id });

    expect(resumeFor(stopPayload('conv-1'))?.followup_message).toContain('check_pending_instructions');
  });

  test('用户在页面上主动结束了对话：不叫', () => {
    const h = hub();
    const thread = h.attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });
    h.recordUserReply({ threadId: thread.id, sessionId: 'sess-A', text: '结束', end: true });

    expect(resumeFor(stopPayload('conv-1'))).toBeNull();
  });

  test('recordReplyDelivered 只标记该会话里最近一条用户回复，且可重复调用', () => {
    const h = hub();
    const thread = h.attachSession({ sessionId: 'sess-A', workSummary: '做完了', title: 'cursor-feedback', standby: false, conversationId: 'conv-1' });
    h.recordUserReply({ threadId: thread.id, sessionId: 'sess-A', text: '回复一' });

    h.recordReplyDelivered(thread.id, 'sess-A');
    h.recordReplyDelivered(thread.id, 'sess-A');
    h.recordReplyDelivered(thread.id, 'sess-NONE');

    const replies = ThreadStore.messages(thread.id).filter((m) => m.kind === 'reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.delivered).toBe(true);
  });
});

describe('stop 钩子命令行：--tool-prefix', () => {
  test('带上就取这个值；没带 / 缺值 / 含奇怪字符一律当没传', () => {
    expect(toolPrefixFromArgs(['node', 'stop-hook.js', '--tool-prefix', 'cursor-mcp-chat'])).toBe('cursor-mcp-chat');
    expect(toolPrefixFromArgs(['node', 'stop-hook.js'])).toBe('');
    expect(toolPrefixFromArgs(['node', 'stop-hook.js', '--tool-prefix'])).toBe('');
    expect(toolPrefixFromArgs(['node', 'stop-hook.js', '--tool-prefix', 'a b; rm -rf /'])).toBe('');
  });
});
