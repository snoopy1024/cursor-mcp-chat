import fs from 'fs';
import os from 'os';
import path from 'path';
import { PendingInstructionStore } from '../utils/pending-instruction-store.js';
import { ThreadStore } from '../server/hub/thread-store.js';
import { buildContext, injectQueued } from '../hooks/inject-queued.js';

// 排队队列、对话、钩子路由都会落盘：每个用例用独立临时目录
beforeEach(() => {
  process.env['MCP_FEEDBACK_DATA_DIR'] = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-hook-test-'));
});

const newThread = (title: string): string => ThreadStore.create({ title, titleSource: 'ai' }).id;

const shellCall = (conversationId: string, root: string) => ({
  hook_event_name: 'postToolUse',
  tool_name: 'Shell',
  conversation_id: conversationId,
  workspace_roots: [root],
});

describe('排队存储：只取指定对话', () => {
  test('consumeForThreads 只取走指定对话的指令，其余（含没有归属的）原样保留', () => {
    const a = newThread('proj-a');
    const b = newThread('proj-b');
    PendingInstructionStore.add('给 A', { threadId: a });
    PendingInstructionStore.add('给 B', { threadId: b });
    PendingInstructionStore.add('没有归属');

    const taken = PendingInstructionStore.consumeForThreads([a]);

    expect(taken.map((t) => t.content)).toEqual(['给 A']);
    expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['给 B', '没有归属']);
    expect(PendingInstructionStore.history().map((h) => h.content)).toEqual(['给 A']);
  });

  test('hasPendingForThreads 只读，不消费', () => {
    const a = newThread('proj-a');
    PendingInstructionStore.add('给 A', { threadId: a });

    expect(PendingInstructionStore.hasPendingForThreads([a])).toBe(true);
    expect(PendingInstructionStore.hasPendingForThreads(['t_other'])).toBe(false);
    expect(PendingInstructionStore.list()).toHaveLength(1);
  });
});

describe('钩子：把排队指令实时注入 AI 上下文', () => {
  test('工作区目录名 == 对话标题：注入本对话的指令，别的项目的指令不动', () => {
    const mine = newThread('cursor-feedback');
    const other = newThread('other-project');
    PendingInstructionStore.add('改按钮颜色', { threadId: mine });
    PendingInstructionStore.add('别的项目的事', { threadId: other });

    const { output, taken } = injectQueued(shellCall('conv-1', '/Users/k/Downloads/cursor-feedback'));

    expect(taken).toHaveLength(1);
    expect(String(output['additional_context'])).toContain('[#1] 改按钮颜色');
    expect(String(output['additional_context'])).not.toContain('别的项目的事');
    expect(PendingInstructionStore.list().map((p) => p.content)).toEqual(['别的项目的事']);
  });

  test('对不上任何对话的工作区：不注入，指令留在队列里等 AI 下次汇报时取走（宁可慢也不串线）', () => {
    const mine = newThread('cursor-feedback');
    PendingInstructionStore.add('改按钮颜色', { threadId: mine });

    const { output, taken } = injectQueued(shellCall('conv-9', '/tmp/unrelated'));

    expect(output).toEqual({});
    expect(taken).toHaveLength(0);
    expect(PendingInstructionStore.list()).toHaveLength(1);
  });

  test('取走一次后不会重复注入', () => {
    const mine = newThread('cursor-feedback');
    PendingInstructionStore.add('只说一次', { threadId: mine });
    const call = shellCall('conv-1', '/x/cursor-feedback');

    expect(injectQueued(call).taken).toHaveLength(1);
    expect(injectQueued(call).output).toEqual({});
  });

  test('学到的路由优先于目录名：collect_feedback 把 Cursor 对话和网页对话绑定起来', () => {
    const thread = newThread('我的任务');
    PendingInstructionStore.add('按这个改', { threadId: thread });

    // AI 汇报时钩子看到 title，顺手记下 conv-7 ↔ 「我的任务」；汇报工具本身不触发注入
    const learned = injectQueued({
      hook_event_name: 'postToolUse',
      tool_name: 'MCP:collect_feedback',
      conversation_id: 'conv-7',
      tool_input: { title: '我的任务', work_summary: '汇报' },
      workspace_roots: ['/tmp/dir-name-does-not-match'],
    });
    expect(learned.taken).toHaveLength(0);
    expect(PendingInstructionStore.list()).toHaveLength(1);

    // 之后同一个对话里的任何工具调用，即使目录名对不上，也能送达
    const { taken } = injectQueued(shellCall('conv-7', '/tmp/dir-name-does-not-match'));
    expect(taken.map((t) => t.content)).toEqual(['按这个改']);
  });

  test('tool_input 是 JSON 字符串时同样能学到路由', () => {
    const thread = newThread('字符串参数');
    PendingInstructionStore.add('指令', { threadId: thread });

    injectQueued({
      tool_name: 'MCP:collect_feedback',
      conversation_id: 'conv-s',
      tool_input: JSON.stringify({ title: '字符串参数' }),
    });

    expect(injectQueued(shellCall('conv-s', '/tmp/x')).taken).toHaveLength(1);
  });

  test('不同 Cursor 对话各走各的，互不串线', () => {
    const x = newThread('proj-x');
    const y = newThread('proj-y');
    for (const [conv, title] of [['conv-x', 'proj-x'], ['conv-y', 'proj-y']] as const) {
      injectQueued({ tool_name: 'MCP:collect_feedback', conversation_id: conv, tool_input: { title } });
    }
    PendingInstructionStore.add('给 X', { threadId: x });
    PendingInstructionStore.add('给 Y', { threadId: y });

    expect(injectQueued(shellCall('conv-y', '/tmp/a')).taken.map((t) => t.content)).toEqual(['给 Y']);
    expect(injectQueued(shellCall('conv-x', '/tmp/a')).taken.map((t) => t.content)).toEqual(['给 X']);
  });

  test('反馈收集器自己的工具不处理（它们自己会送达指令）', () => {
    const mine = newThread('cursor-feedback');
    PendingInstructionStore.add('留给 check_pending_instructions', { threadId: mine });

    const { taken } = injectQueued({
      tool_name: 'MCP:check_pending_instructions',
      conversation_id: 'conv-1',
      workspace_roots: ['/x/cursor-feedback'],
    });

    expect(taken).toHaveLength(0);
    expect(PendingInstructionStore.list()).toHaveLength(1);
  });

  test('注入文本带序号，多条按先后顺序', () => {
    const text = buildContext([
      { id: '1', content: '第一件', createdAt: 1 },
      { id: '2', content: '第二件', createdAt: 2 },
    ]);

    expect(text).toContain('[#1] 第一件');
    expect(text.indexOf('第一件')).toBeLessThan(text.indexOf('第二件'));
    expect(text).toContain('[#2] 第二件');
  });

  test('垃圾输入不抛错，原样放行', () => {
    expect(() => injectQueued({})).not.toThrow();
    expect(injectQueued({}).output).toEqual({});
    expect(injectQueued({ workspace_roots: 'not-an-array', tool_name: 42 }).output).toEqual({});
  });
});
