import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError } from '../../src/providers/errors.ts';
import {
  createLimiter,
  createMemorySlotStore,
  type SlotRule,
} from '../../src/providers/rateLimiter.ts';

/*
 * The limiter's pacing, with fake timers: the in-memory store follows the same rules as
 * the Postgres store (tested against a real database in tests/integration).
 */

const T0 = new Date('2026-12-13T10:00:00.000Z').getTime();

function limiterWith(rule: SlotRule, maxWaitMs = 60_000) {
  const store = createMemorySlotStore();
  return { store, limiter: createLimiter({ provider: 'nominatim', rule, store, maxWaitMs }) };
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('pacing', () => {
  it('starts requests at least gapMs apart, in the order they asked', async () => {
    const { limiter } = limiterWith({ gapMs: 1100 });
    const started: [string, number][] = [];
    const request = (name: string) =>
      limiter.acquire().then(() => started.push([name, Date.now() - T0]));

    const all = Promise.all([request('a'), request('b'), request('c')]);
    await vi.advanceTimersByTimeAsync(3000);
    await all;

    expect(started).toEqual([
      ['a', 0],
      ['b', 1100],
      ['c', 2200],
    ]);
  });

  it('does not wait after a quiet period', async () => {
    const { limiter } = limiterWith({ gapMs: 1100 });
    await limiter.acquire();
    await vi.advanceTimersByTimeAsync(5000);

    let startedAt: number | undefined;
    void limiter.acquire().then(() => (startedAt = Date.now() - T0));
    await vi.advanceTimersByTimeAsync(0);

    expect(startedAt).toBe(5000);
  });

  it('waits only for the rest of the gap when asked part-way through it', async () => {
    const { limiter } = limiterWith({ gapMs: 1100 });
    await limiter.acquire();
    await vi.advanceTimersByTimeAsync(400);

    let startedAt: number | undefined;
    void limiter.acquire().then(() => (startedAt = Date.now() - T0));
    await vi.advanceTimersByTimeAsync(699);
    expect(startedAt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(startedAt).toBe(1100);
  });

  it('refuses a request that would queue longer than maxWaitMs, as "busy"', async () => {
    const { limiter } = limiterWith({ gapMs: 1100 }, 2000);
    const first = limiter.acquire();
    const second = limiter.acquire(); // waits 1100 ms
    const third = limiter.acquire(); // would wait 2200 ms

    await expect(third).rejects.toMatchObject({ kind: 'busy', provider: 'nominatim' });
    await vi.advanceTimersByTimeAsync(1100);
    await expect(Promise.all([first, second])).resolves.toBeDefined();
  });
});

describe('daily quota', () => {
  it('refuses requests over the daily limit, and allows them again the next UTC day', async () => {
    const { limiter } = limiterWith({ gapMs: 0, dailyLimit: 2 });
    await limiter.acquire();
    await limiter.acquire();

    await expect(limiter.acquire()).rejects.toMatchObject({ kind: 'quota' });

    vi.setSystemTime(new Date('2026-12-14T00:00:00.000Z'));
    await expect(limiter.acquire()).resolves.toBeUndefined();
  });
});

describe('block', () => {
  it('refuses every request after a block, naming the reason and the command to clear it', async () => {
    const { limiter, store } = limiterWith({ gapMs: 1100 });
    await limiter.block('HTTP 403');

    const error = await limiter.acquire().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'blocked', provider: 'nominatim' });
    expect((error as Error).message).toContain('HTTP 403');
    expect((error as Error).message).toContain('npm run providers:unblock -- nominatim');
    expect(store.blocked.get('nominatim')).toBe('HTTP 403');
  });
});
