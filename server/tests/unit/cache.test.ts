import { afterEach, describe, expect, it, vi } from 'vitest';
import { cached, cacheKey, createMemoryCache } from '../../src/providers/cache.ts';
import { recordingLogger } from '../helpers/logs.ts';

describe('cacheKey', () => {
  it('is a SHA-256 hex digest', () => {
    expect(cacheKey('nominatim', { q: 'museum' })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not depend on the order of parameters, at any depth', () => {
    expect(cacheKey('nominatim', { q: 'museum', limit: '20', box: { a: 1, b: 2 } })).toBe(
      cacheKey('nominatim', { box: { b: 2, a: 1 }, limit: '20', q: 'museum' }),
    );
  });

  it('differs when the service or any parameter differs', () => {
    const base = cacheKey('nominatim', { q: 'museum' });
    expect(cacheKey('openmeteo', { q: 'museum' })).not.toBe(base);
    expect(cacheKey('nominatim', { q: 'museums' })).not.toBe(base);
    expect(cacheKey('nominatim', { q: 'museum', bounded: '1' })).not.toBe(base);
  });
});

describe('cached', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const entry = {
    provider: 'nominatim' as const,
    key: cacheKey('nominatim', { q: 'x' }),
    ttlMs: 60_000,
  };

  it('calls the service once; the second call is answered from the cache', async () => {
    const cache = createMemoryCache();
    const { logger, lines } = recordingLogger();
    let loads = 0;
    const load = () => Promise.resolve({ answer: ++loads });

    const first = await cached(cache, logger, entry, load);
    const second = await cached(cache, logger, entry, load);

    expect(loads).toBe(1);
    expect(second.response).toEqual(first.response);
    expect(lines.map((line) => line.message)).toEqual(['provider cache hit']);
  });

  it('calls the service again once the entry has expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-13T10:00:00Z') });
    const cache = createMemoryCache();
    const { logger } = recordingLogger();
    let loads = 0;
    const load = () => Promise.resolve(++loads);

    await cached(cache, logger, entry, load);
    vi.setSystemTime(new Date('2026-12-13T10:00:59.999Z'));
    await cached(cache, logger, entry, load);
    expect(loads).toBe(1);

    vi.setSystemTime(new Date('2026-12-13T10:01:00.000Z'));
    await cached(cache, logger, entry, load);
    expect(loads).toBe(2);
  });

  it('does not cache a failure', async () => {
    const cache = createMemoryCache();
    const { logger } = recordingLogger();
    const failing = () => Promise.reject(new Error('down'));

    await expect(cached(cache, logger, entry, failing)).rejects.toThrow('down');
    expect(cache.size()).toBe(0);
  });
});
