import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { inject } from 'vitest';
import { createPrismaClient } from '../../src/db.ts';
import { cacheKey, createPostgresCache } from '../../src/providers/cache.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import { createPostgresSlotStore } from '../../src/providers/rateLimiter.ts';
import { disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/*
 * The shared, cross-process parts against the real test database: two Prisma clients
 * stand in for two processes (say, the server and the evaluation).
 */

const otherProcess = createPrismaClient(inject('databaseUrl'));

beforeEach(resetDatabase);
afterAll(async () => {
  await otherProcess.$disconnect();
  await disconnect();
});

describe('Postgres slot store', () => {
  it('gives concurrent requests from two processes distinct slots, gapMs apart', async () => {
    // A long gap makes the few milliseconds between the statements negligible.
    const gapMs = 60_000;
    const server = createPostgresSlotStore(testPrisma());
    const evaluation = createPostgresSlotStore(otherProcess);

    const reservations = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        (i % 2 === 0 ? server : evaluation).reserve('nominatim', { gapMs }),
      ),
    );

    const waits = reservations.map((r) => r.waitMs).sort((a, b) => a - b);
    waits.forEach((wait, slot) => {
      // Slot n starts n gaps after the first one.
      expect(Math.abs(wait - slot * gapMs)).toBeLessThan(1000);
    });
  });

  it('does not make a request wait after a quiet period', async () => {
    const store = createPostgresSlotStore(testPrisma());
    await store.reserve('nominatim', { gapMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));

    await expect(store.reserve('nominatim', { gapMs: 1 })).resolves.toEqual({ waitMs: 0 });
  });

  it('keeps services independent', async () => {
    const store = createPostgresSlotStore(testPrisma());
    await store.reserve('nominatim', { gapMs: 60_000 });

    await expect(store.reserve('openmeteo', { gapMs: 60_000 })).resolves.toEqual({ waitMs: 0 });
  });

  it('enforces the daily limit and resets it on a new UTC day', async () => {
    const store = createPostgresSlotStore(testPrisma());
    const rule = { gapMs: 0, dailyLimit: 2 };
    await store.reserve('openmeteo', rule);
    await store.reserve('openmeteo', rule);

    await expect(store.reserve('openmeteo', rule)).rejects.toMatchObject({ kind: 'quota' });

    // Pretend the counter is from yesterday.
    await testPrisma()
      .$executeRaw`UPDATE provider_slots SET day = day - 1 WHERE provider = 'openmeteo'`;
    await expect(store.reserve('openmeteo', rule)).resolves.toBeDefined();
    const slot = await testPrisma().providerSlot.findUniqueOrThrow({
      where: { provider: 'openmeteo' },
    });
    expect(slot.usedToday).toBe(1);
  });

  it('refuses every process once blocked, until the block is cleared', async () => {
    await createPostgresSlotStore(testPrisma()).markBlocked('nominatim', 'HTTP 429 on 2026-12-13');

    const error = await createPostgresSlotStore(otherProcess)
      .reserve('nominatim', { gapMs: 1100 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'blocked' });
    expect((error as Error).message).toContain('HTTP 429 on 2026-12-13');

    // What npm run providers:unblock does.
    await testPrisma().providerSlot.update({
      where: { provider: 'nominatim' },
      data: { blockedAt: null, blockedReason: null },
    });
    await expect(
      createPostgresSlotStore(otherProcess).reserve('nominatim', { gapMs: 1100 }),
    ).resolves.toBeDefined();
  });

  it('cannot store a block without a reason (CHECK constraint)', async () => {
    await expect(
      testPrisma().$executeRaw`
        INSERT INTO provider_slots (provider, next_slot, day, blocked_at)
        VALUES ('nominatim', now(), current_date, now())`,
    ).rejects.toThrow(/provider_slots_block_has_reason/);
  });
});

describe('Postgres cache', () => {
  const key = cacheKey('nominatim', { q: 'museum' });

  it('returns what was stored, as JSON', async () => {
    const cache = createPostgresCache(testPrisma());
    await cache.set(key, 'nominatim', [{ name: 'Hawa Mahal', lat: '26.92' }], 60_000);

    const hit = await cache.get(key);

    expect(hit?.response).toEqual([{ name: 'Hawa Mahal', lat: '26.92' }]);
    expect(hit?.fetchedAt).toBeInstanceOf(Date);
  });

  it('is shared between processes', async () => {
    await createPostgresCache(testPrisma()).set(key, 'nominatim', [], 60_000);

    await expect(createPostgresCache(otherProcess).get(key)).resolves.toMatchObject({
      response: [],
    });
  });

  it('does not return an expired entry, and overwrites it on the next store', async () => {
    const cache = createPostgresCache(testPrisma());
    await cache.set(key, 'nominatim', ['old'], 1);
    await new Promise((resolve) => setTimeout(resolve, 10));

    await expect(cache.get(key)).resolves.toBeUndefined();

    await cache.set(key, 'nominatim', ['new'], 60_000);
    await expect(cache.get(key)).resolves.toMatchObject({ response: ['new'] });
    await expect(testPrisma().apiCache.count()).resolves.toBe(1);
  });
});
