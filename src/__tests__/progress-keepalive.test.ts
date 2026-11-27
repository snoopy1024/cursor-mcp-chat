import { jest } from '@jest/globals';
import {
  NO_TOKEN_MAX_WAIT_SECONDS,
  PROGRESS_INTERVAL_MS,
  hasProgressToken,
  safeWaitSeconds,
  startProgressKeepalive
} from '../utils/progress-keepalive.js';

type FakeExtra = Parameters<typeof startProgressKeepalive>[0];

function makeExtra(progressToken?: string | number): {
  extra: FakeExtra;
  sent: Array<{ method: string; params: Record<string, unknown> }>;
  abort: () => void;
} {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const controller = new AbortController();
  const extra = {
    signal: controller.signal,
    requestId: 1,
    _meta: progressToken === undefined ? undefined : { progressToken },
    sendNotification: async (n: { method: string; params: Record<string, unknown> }) => {
      sent.push(n);
    },
    sendRequest: async () => ({})
  } as unknown as FakeExtra;
  return { extra, sent, abort: () => controller.abort() };
}

describe('progress 心跳', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('有 progressToken：按间隔发送单调递增的 progress 通知', () => {
    const { extra, sent } = makeExtra('tok-1');
    const stop = startProgressKeepalive(extra, 240, '等待中');

    jest.advanceTimersByTime(PROGRESS_INTERVAL_MS * 3);
    stop();

    expect(sent).toHaveLength(3);
    expect(sent[0]!.method).toBe('notifications/progress');
    expect(sent[0]!.params['progressToken']).toBe('tok-1');
    expect(sent[0]!.params['total']).toBe(240);
    const progress = sent.map((n) => n.params['progress'] as number);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(new Set(progress).size).toBe(3);
  });

  test('stop 之后不再发送，且可重复调用', () => {
    const { extra, sent } = makeExtra(7);
    const stop = startProgressKeepalive(extra, 60, 'x');

    jest.advanceTimersByTime(PROGRESS_INTERVAL_MS);
    stop();
    stop();
    jest.advanceTimersByTime(PROGRESS_INTERVAL_MS * 4);

    expect(sent).toHaveLength(1);
  });

  test('调用被取消（abort）时自动停止', () => {
    const { extra, sent, abort } = makeExtra('tok-2');
    startProgressKeepalive(extra, 60, 'x');

    jest.advanceTimersByTime(PROGRESS_INTERVAL_MS);
    abort();
    jest.advanceTimersByTime(PROGRESS_INTERVAL_MS * 4);

    expect(sent).toHaveLength(1);
  });

  test('没有 progressToken：不发送任何通知', () => {
    const { extra, sent } = makeExtra();
    const stop = startProgressKeepalive(extra, 60, 'x');

    jest.advanceTimersByTime(PROGRESS_INTERVAL_MS * 5);
    stop();

    expect(hasProgressToken(extra)).toBe(false);
    expect(sent).toHaveLength(0);
  });

  test('safeWaitSeconds：有 token 按要求来，没 token 压到安全上限', () => {
    const withToken = makeExtra('t').extra;
    const withoutToken = makeExtra().extra;

    expect(safeWaitSeconds(withToken, 240)).toBe(240);
    expect(safeWaitSeconds(withoutToken, 240)).toBe(NO_TOKEN_MAX_WAIT_SECONDS);
    expect(safeWaitSeconds(withoutToken, 30)).toBe(30);
  });
});
