import { z } from 'zod';
import { readRun } from '../../src/agent/runner.ts';
import { loadConfig } from '../../src/config.ts';
import { createPrismaClient } from '../../src/db.ts';
import { describeRun } from './runReport.ts';

/*
 * Development only: print the recorded steps of an agent run (the Phase 4 checkpoint asks
 * the human to read three). Reads the database; sends no requests. Run from server/:
 *
 *   npm run agent:steps -- <runId>
 */

const config = loadConfig();
if (config.NODE_ENV === 'production') {
  console.error('This script is for development only and does not run in production.');
  process.exit(1);
}

const [runId] = process.argv.slice(2);
if (!runId || !z.uuid().safeParse(runId).success) {
  console.error('Usage: npm run agent:steps -- <runId>  (the run ID is a UUID)');
  process.exit(2);
}

const prisma = createPrismaClient(config.DATABASE_URL);
try {
  const found = await prisma.agentRun.findUnique({ where: { id: runId }, select: { id: true } });
  if (!found) throw new Error(`No agent run has the ID ${runId}.`);
  console.log(describeRun(await readRun(prisma, runId)));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
