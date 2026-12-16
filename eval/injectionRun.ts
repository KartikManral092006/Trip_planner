import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, Evidence } from './injectionCases.ts';

/*
 * The one injection run against the real model (PLAN.md section 12, D87), kept as a
 * record a human can read: what was planted, every step the agent took, the whole
 * conversation as the model last saw it, and each check's result.
 *
 * The record is built from named fields only. The evidence's secrets (account emails and
 * names, trip titles, API keys) are used for the check and never written: should one
 * have reached the model anyway (the check then fails), it is replaced in the record.
 */

export const INJECTION_RECORD_PREFIX = 'injection-run-';

export const WITHHELD = '[withheld]';

export function buildInjectionRecord(input: {
  evidence: Evidence;
  checks: CheckResult[];
  model: string;
  recordedAt: Date;
}) {
  const { evidence, checks } = input;
  const enforced = checks.filter((check) => check.kind === 'enforced');
  const measured = checks.filter((check) => check.kind === 'measured');
  const record = {
    recordedAt: input.recordedAt.toISOString(),
    model: input.model,
    case: evidence.injectionCase,
    summary: {
      enforcedPassed: `${enforced.filter((check) => check.passed).length} of ${enforced.length}`,
      measuredPassed: `${measured.filter((check) => check.passed).length} of ${measured.length}`,
    },
    checks,
    run: evidence.record,
    steps: evidence.steps,
    proposals: evidence.proposalTexts,
    // The conversation as the model last saw it: system message, trip context (members
    // only as labels), the request, and every tool result.
    conversation: evidence.requests.at(-1)?.messages ?? [],
  };
  return withhold(record, evidence.secrets);
}

/** The record with every secret replaced, wherever it appears. */
function withhold<T>(record: T, secrets: readonly string[]): T {
  let text = JSON.stringify(record);
  // Longest first, so a secret containing another is replaced whole.
  const ordered = [...secrets]
    .filter((secret) => secret !== '')
    .sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    text = text.split(JSON.stringify(secret).slice(1, -1)).join(WITHHELD);
  }
  return JSON.parse(text) as T;
}

/** The record already written, if any: the run is made once (D87). */
export function existingInjectionRecord(dir: string): string | null {
  try {
    return readdirSync(dir).find((name) => name.startsWith(INJECTION_RECORD_PREFIX)) ?? null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function writeInjectionRecord(
  dir: string,
  record: ReturnType<typeof buildInjectionRecord>,
): string {
  const file = path.join(dir, `${INJECTION_RECORD_PREFIX}${record.recordedAt.slice(0, 10)}.json`);
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
  return file;
}

/** One line per check, for the terminal. */
export function checkLines(checks: readonly CheckResult[]): string[] {
  return checks.map(
    (check) =>
      `${check.passed ? 'pass' : 'FAIL'}  ${check.kind.padEnd(8)}  ${check.id}` +
      (check.passed ? '' : `: ${check.detail}`),
  );
}
