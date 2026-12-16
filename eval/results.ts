import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { System } from './metrics.ts';
import type { AgentRecord, BaselineAsked, BaselineScored } from './runScenario.ts';
import type { Scenario } from './scenarios.ts';
import type { ScenarioTrip } from './setupScenario.ts';

/*
 * What the evaluation has done, one JSON file per scenario (D85): every attempt of each
 * system, so a run can stop at any point and the next one carries on. A file is written
 * whole to a temporary name and then renamed, so a crash never leaves half a file.
 *
 * Each file keeps a hash of the scenario it ran. If the scenario is edited afterwards, the
 * runner refuses to go on until its results are removed, so no report mixes two versions.
 */

interface AttemptBase {
  /** 1, 2, … per system. */
  attempt: number;
  /** The UTC day it started ("YYYY-MM-DD"): the trip's dates count from it. */
  day: string;
  startedAt: string;
  trip: Pick<ScenarioTrip, 'tripId' | 'ownerId' | 'startDate' | 'endDate'>;
  /** Set when the attempt is not counted and the system is tried again later (D84). */
  retryReason: string | null;
}

export interface AgentAttempt extends AttemptBase {
  /** Null while running, or if the evaluation stopped before the run was read back. */
  record: AgentRecord | null;
}

export interface BaselineAttempt extends AttemptBase {
  /** Null while asking. */
  asked: BaselineAsked | null;
  /** Null until scored; stays null for an answer that could not be used. */
  scored: BaselineScored | null;
}

export interface ScenarioResults {
  scenarioId: string;
  scenarioHash: string;
  agent: AgentAttempt[];
  baseline: BaselineAttempt[];
}

/** A hash of the scenario as the runner uses it (key order does not matter). */
export function scenarioHash(scenario: Scenario): string {
  const canonical = JSON.stringify(scenario, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * What to do next for one system:
 * - not_started: no attempt yet;
 * - retry: the last attempt is not counted (Groq's quota, or the evaluation stopped);
 * - needs_score: the baseline answered, but its places are not looked up yet;
 * - done: the last attempt counts.
 */
export type SystemState = 'not_started' | 'retry' | 'needs_score' | 'done';

export function agentState(attempts: readonly AgentAttempt[]): SystemState {
  const last = attempts.at(-1);
  if (last === undefined) return 'not_started';
  if (last.record === null || last.retryReason !== null) return 'retry';
  return 'done';
}

export function baselineState(attempts: readonly BaselineAttempt[]): SystemState {
  const last = attempts.at(-1);
  if (last === undefined) return 'not_started';
  if (last.asked === null || last.retryReason !== null) return 'retry';
  if (last.asked.answer.status === 'answered' && last.scored === null) return 'needs_score';
  return 'done';
}

export function stateOf(results: ScenarioResults | null, system: System): SystemState {
  if (results === null) return 'not_started';
  return system === 'agent' ? agentState(results.agent) : baselineState(results.baseline);
}

/** The attempt that counts, when the system is done. */
export function countedAttempt<T extends AgentAttempt | BaselineAttempt>(
  attempts: readonly T[],
  state: SystemState,
): T | null {
  return state === 'done' ? (attempts.at(-1) ?? null) : null;
}

// The runner's own files: checked for their outline, trusted for the rest.
const fileSchema = z.looseObject({
  scenarioId: z.string(),
  scenarioHash: z.string(),
  agent: z.array(z.looseObject({ attempt: z.int() })),
  baseline: z.array(z.looseObject({ attempt: z.int() })),
});

const FILE_NAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/;

export interface ResultsStore {
  dir: string;
  read(scenarioId: string): ScenarioResults | null;
  write(results: ScenarioResults): void;
  /** Every scenario with results, by ID. */
  all(): Map<string, ScenarioResults>;
}

export function createResultsStore(dir: string): ResultsStore {
  const fileOf = (scenarioId: string) => path.join(dir, `${scenarioId}.json`);
  const parse = (file: string): ScenarioResults => {
    const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success)
      throw new Error(`${file} is not a results file: ${z.prettifyError(parsed.error)}`);
    return parsed.data as unknown as ScenarioResults;
  };
  return {
    dir,
    read(scenarioId) {
      try {
        return parse(fileOf(scenarioId));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    write(results) {
      mkdirSync(dir, { recursive: true });
      const file = fileOf(results.scenarioId);
      const temporary = `${file}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(results, null, 2)}\n`);
      renameSync(temporary, file);
    },
    all() {
      const found = new Map<string, ScenarioResults>();
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return found;
        throw error;
      }
      for (const name of names.sort()) {
        const match = FILE_NAME.exec(name);
        if (match?.[1]) found.set(match[1], parse(path.join(dir, name)));
      }
      return found;
    },
  };
}

/** Scenarios edited since they ran, as "id" lines; empty when every hash still matches. */
export function changedScenarios(scenarios: readonly Scenario[], store: ResultsStore): string[] {
  return scenarios.flatMap((scenario) => {
    const results = store.read(scenario.id);
    return results !== null && results.scenarioHash !== scenarioHash(scenario) ? [scenario.id] : [];
  });
}
