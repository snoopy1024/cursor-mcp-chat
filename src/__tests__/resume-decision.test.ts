import { DEFAULT_MAX_RESUMES, DEFAULT_REPLY_GRACE_MS, decideResume, type ResumeInput } from '../hooks/resume-decision.js';
import type { ThreadMessage } from '../server/hub/thread-store.js';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function input(patch: Partial<ResumeInput> = {}): ResumeInput {
  return {
    status: 'completed',
    loopCount: 0,
    thread: { id: 't1', status: 'waiting', statusSince: NOW - 5 * MIN, waitingSessionId: 'sess-1' },
    messages: [],
    hasPending: false,
    now: NOW,
    fuseMs: 60 * MIN,
    maxResumes: DEFAULT_MAX_RESUMES,
    replyGraceMs: DEFAULT_REPLY_GRACE_MS,
    imagePath: () => null,
    ...patch
  };
}

function reply(patch: Partial<ThreadMessage> = {}): ThreadMessage {
  return { id: 'm1', role: 'user', kind: 'reply', text: '继续改第二点', ts: NOW - 30_000, ...patch };
}

describe('stop 钩子：AI 结束本轮时要不要叫回来', () => {
  describe('网页还在等（waiting）', () => {
    test('叫它回去 wait_feedback，并带上会话 ID，且不让它传 wait_seconds', () => {
      const out = decideResume(input());
      expect(out).not.toBeNull();
      expect(out!.followup_message).toContain('wait_feedback({ session_id: "sess-1" })');
      expect(out!.followup_message).toContain('不要传 wait_seconds');
    });

    test('带 toolPrefix 时提示语里的工具名带上 MCP 名字；不带就只写工具名', () => {
      const withPrefix = decideResume(input({ toolPrefix: 'cursor-mcp-chat' }))!.followup_message;
      expect(withPrefix).toContain('cursor-mcp-chat.wait_feedback({ session_id: "sess-1" })');
      expect(withPrefix).toContain('cursor-mcp-chat.collect_feedback');
      const bare = decideResume(input())!.followup_message;
      expect(bare).toContain('wait_feedback({ session_id: "sess-1" })');
      expect(bare).not.toContain('.wait_feedback');
      expect(bare).not.toContain('mcp-feedback-collector-stdio');
    });

    test('等待已经超过熔断线：页面会宣布任务结束，不再叫回', () => {
      const thread = { id: 't1', status: 'waiting' as const, statusSince: NOW - 61 * MIN, waitingSessionId: 'sess-1' };
      expect(decideResume(input({ thread }))).toBeNull();
    });

    test('没有会话 ID 就没法叫回', () => {
      const thread = { id: 't1', status: 'waiting' as const, statusSince: NOW, waitingSessionId: undefined };
      expect(decideResume(input({ thread }))).toBeNull();
    });
  });

  describe('该放行的情况', () => {
    test('用户在 Cursor 里点了停止（aborted）或出错（error）：绝不续', () => {
      expect(decideResume(input({ status: 'aborted' }))).toBeNull();
      expect(decideResume(input({ status: 'error' }))).toBeNull();
    });

    test('已经叫回过太多次：放行，防止死循环', () => {
      expect(decideResume(input({ loopCount: DEFAULT_MAX_RESUMES }))).toBeNull();
      expect(decideResume(input({ loopCount: DEFAULT_MAX_RESUMES - 1 }))).not.toBeNull();
    });

    test('maxResumes=0 等于关掉这个功能', () => {
      expect(decideResume(input({ maxResumes: 0 }))).toBeNull();
    });

    test('找不到对应的网页对话（没认领）：不乱叫', () => {
      expect(decideResume(input({ thread: undefined }))).toBeNull();
    });

    test('用户在页面上主动结束了对话：不叫', () => {
      const thread = { id: 't1', status: 'ended' as const, statusSince: NOW, waitingSessionId: undefined };
      expect(decideResume(input({ thread }))).toBeNull();
    });

    test('正常收尾（working，没有排队指令，也没有漏收的回复）：放行', () => {
      const thread = { id: 't1', status: 'working' as const, statusSince: NOW - MIN, waitingSessionId: undefined };
      expect(decideResume(input({ thread, messages: [reply({ delivered: true })] }))).toBeNull();
    });
  });

  describe('AI 在干活时漏掉的东西（working）', () => {
    const working = { id: 't1', status: 'working' as const, statusSince: NOW - MIN, waitingSessionId: undefined };

    test('队列里还有没取走的指令：叫它去 check_pending_instructions', () => {
      const out = decideResume(input({ thread: working, hasPending: true }));
      expect(out!.followup_message).toContain('check_pending_instructions');
    });

    test('用户刚回复、AI 没取到就结束了：把回复原文塞给它', () => {
      const out = decideResume(input({ thread: working, messages: [reply()] }));
      expect(out!.followup_message).toContain('继续改第二点');
      expect(out!.followup_message).toContain('漏收');
    });

    test('漏收的回复带图片：附上图片的绝对路径', () => {
      const msg = reply({ images: [{ name: 'a.png', type: 'image/png', size: 1, file: 'm1-0.png' }] });
      const out = decideResume(
        input({ thread: working, messages: [msg], imagePath: (id, file) => `/data/${id}/${file}` })
      );
      expect(out!.followup_message).toContain('/data/t1/m1-0.png');
    });

    test('回复已经被标记取走：不重复叫', () => {
      expect(decideResume(input({ thread: working, messages: [reply({ delivered: true })] }))).toBeNull();
    });

    test('回复早就过了宽限期（多半是旧版本没打标记，AI 其实处理过了）：不叫', () => {
      const old = reply({ ts: NOW - DEFAULT_REPLY_GRACE_MS - 1000 });
      expect(decideResume(input({ thread: working, messages: [old] }))).toBeNull();
    });

    test('回复之后 AI 又汇报过：说明处理过了，不叫', () => {
      const report: ThreadMessage = { id: 'm2', role: 'ai', kind: 'report', text: '改好了', ts: NOW - 10_000 };
      expect(decideResume(input({ thread: working, messages: [reply(), report] }))).toBeNull();
    });
  });
});
