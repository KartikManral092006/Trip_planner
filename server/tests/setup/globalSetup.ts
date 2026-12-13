import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { TestProject } from 'vitest/node';
import { createPrismaClient } from '../../src/db.ts';
import { currentRuntime, runtimeProblem } from '../../src/runtime.ts';

/*
 * Runs once before all test files. API tests need a real Postgres (the same engine as
 * production, so constraints and the invite-claiming UPDATE behave as they will live).
 * They use a separate database whose name must end in "_test", created here if needed
 * and brought up to date with the committed migrations. Tests never touch the dev data.
 */

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const SERVER_DIR = path.resolve(import.meta.dirname, '../..');
const TEST_DB_NAME = /^[a-z][a-z0-9_]*_test$/;

function testDatabaseUrl(): URL {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit) return new URL(explicit);

  const base = process.env.DATABASE_URL;
  if (!base) {
    throw new Error('Set DATABASE_URL (or TEST_DATABASE_URL) to run the tests; see .env.example.');
  }
  const url = new URL(base);
  const name = url.pathname.slice(1);
  if (!name.endsWith('_test')) url.pathname = `/${name}_test`;
  return url;
}

async function ensureDatabaseExists(url: URL, name: string): Promise<void> {
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const prisma = createPrismaClient(admin.toString());
  try {
    const found = await prisma.$queryRaw<
      unknown[]
    >`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (found.length === 0) {
      // Identifiers cannot be bound as parameters; the name was checked against
      // TEST_DB_NAME above, so it is only lowercase letters, digits and underscores.
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

function applyMigrations(url: URL): void {
  const require = createRequire(import.meta.url);
  const prismaCli = path.join(
    path.dirname(require.resolve('prisma/package.json')),
    'build/index.js',
  );
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: SERVER_DIR,
    env: { ...process.env, DATABASE_URL: url.toString() },
    stdio: 'pipe',
  });
}

export default async function setup(project: TestProject): Promise<void> {
  // On a Node.js without crypto.argon2, fail once with the reason instead of failing
  // every test that registers a user with an unhelpful TypeError.
  const problem = runtimeProblem(currentRuntime());
  if (problem !== null) throw new Error(problem);

  const envFile = path.resolve(SERVER_DIR, '..', '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile); // the environment wins (CI)

  const url = testDatabaseUrl();
  const name = url.pathname.slice(1);
  if (!TEST_DB_NAME.test(name)) {
    throw new Error(`Refusing to run tests against "${name}": the name must end in "_test".`);
  }

  await ensureDatabaseExists(url, name);
  applyMigrations(url);
  project.provide('databaseUrl', url.toString());
}
