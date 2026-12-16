import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import pg from 'pg';
import { createPrismaClient } from '../server/src/db.ts';

/*
 * The evaluation's database and its lock (D85).
 *
 * - `tripwise_eval` is created when missing and brought up to date with the committed
 *   migrations, as the tests do for `tripwise_test`. The app's data is never touched.
 * - One evaluation at a time: its 15-second Nominatim pacer lives in the process (D84),
 *   so two at once would send 8 requests a minute. The lock is a Postgres advisory lock
 *   held on its own connection to the app's database, where the shared slots are; it ends
 *   when that connection closes, even if the process is killed.
 */

const SERVER_DIR = path.resolve(import.meta.dirname, '..', 'server');

/** Not used by anything else (the agent runner's daily-limit lock is 4_204_001). */
export const EVAL_LOCK = 4_204_085;

/** Creates the database if it does not exist. The name was checked by loadEvalConfig. */
export async function ensureDatabase(url: string, name: string): Promise<boolean> {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`Unsafe database name: ${name}`);
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const prisma = createPrismaClient(admin.toString());
  try {
    const found = await prisma.$queryRaw<
      unknown[]
    >`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found.length > 0) return false;
    // Identifiers cannot be bound as parameters; the name was checked above.
    await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
    return true;
  } finally {
    await prisma.$disconnect();
  }
}

/** Applies the committed migrations (prisma migrate deploy never creates new ones). */
export function applyMigrations(url: string): void {
  const require = createRequire(import.meta.url);
  const prismaCli = path.join(
    path.dirname(require.resolve('prisma/package.json')),
    'build/index.js',
  );
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: SERVER_DIR,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}

export interface EvalLock {
  release(): Promise<void>;
}

/** Takes the evaluation's lock, or returns null when another evaluation holds it. */
export async function acquireEvalLock(mainDatabaseUrl: string): Promise<EvalLock | null> {
  const client = new pg.Client({ connectionString: mainDatabaseUrl });
  await client.connect();
  try {
    const result = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1::bigint) AS locked',
      [EVAL_LOCK],
    );
    if (result.rows[0]?.locked !== true) {
      await client.end();
      return null;
    }
  } catch (error) {
    await client.end();
    throw error;
  }
  return {
    // Closing the session releases a session-level lock.
    release: () => client.end(),
  };
}
