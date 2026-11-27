import { waitUntil } from '../utils/wait-until.js';

describe('waitUntil', () => {
  test('条件一开始就成立：立即返回 true', async () => {
    const startedAt = Date.now();
    await expect(waitUntil(() => true, 1000, 50)).resolves.toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(100);
  });

  test('期限内条件变为成立：返回 true，且不用等满', async () => {
    let ready = false;
    setTimeout(() => {
      ready = true;
    }, 80);

    const startedAt = Date.now();
    await expect(waitUntil(() => ready, 2000, 20)).resolves.toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  test('一直不成立：等满期限后返回 false', async () => {
    const startedAt = Date.now();
    await expect(waitUntil(() => false, 150, 30)).resolves.toBe(false);
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(140);
    expect(elapsed).toBeLessThan(1000);
  });
});
