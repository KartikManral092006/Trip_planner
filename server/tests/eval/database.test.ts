import { afterAll, describe, expect, inject, it } from 'vitest';
import { acquireEvalLock, applyMigrations, ensureDatabase } from '../../../eval/database.ts';
import { createPrismaClient } from '../../src/db.ts';

/*
 * The evaluation's database and lock (D85), on the test server. The scratch database is
 * made by this file and dropped at its end.
 */

const testUrl = inject('databaseUrl');
const scratchName = `${new URL(testUrl).pathname.slice(1)}_scratch_eval`;
const scratchUrl = (() => {
  const url = new URL(testUrl);
  url.pathname = `/${scratchName}`;
  return url.toString();
})();

afterAll(async () => {
  const admin = new URL(testUrl);
  admin.pathname = '/postgres';
  const prisma = createPrismaClient(admin.toString());
  // The name is built above from the test database's name: letters, digits, underscores.
  await prisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`);
  await prisma.$disconnect();
});

describe('the evaluation database', () => {
  it('is created once and brought up to date with the migrations', async () => {
    expect(await ensureDatabase(scratchUrl, scratchName)).toBe(true);
    expect(await ensureDatabase(scratchUrl, scratchName)).toBe(false);
    applyMigrations(scratchUrl);
    const prisma = createPrismaClient(scratchUrl);
    try {
      expect(await prisma.agentRun.count()).toBe(0);
    } finally {
      await prisma.$disconnect();
    }
  }, 60_000);

  it('refuses a name that could carry SQL', async () => {
    await expect(ensureDatabase(scratchUrl, 'x"; DROP DATABASE tripwise; --')).rejects.toThrow(
      /Unsafe database name/,
    );
  });
});

describe('the evaluation lock', () => {
  it('lets one evaluation run at a time, and frees the lock when it ends', async () => {
    const first = await acquireEvalLock(testUrl);
    expect(first).not.toBeNull();
    expect(await acquireEvalLock(testUrl)).toBeNull();
    await first?.release();
    const again = await acquireEvalLock(testUrl);
    expect(again).not.toBeNull();
    await again?.release();
  });
});
