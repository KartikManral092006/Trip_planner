import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type AgentAttempt,
  agentState,
  type BaselineAttempt,
  baselineState,
  changedScenarios,
  createResultsStore,
  type ScenarioResults,
  scenarioHash,
} from '../../../eval/results.ts';
import type { AgentRecord, BaselineAsked } from '../../../eval/runScenario.ts';
import type { Scenario } from '../../../eval/scenarios.ts';

/* The evaluation's result files (D85): what is done, what to retry, edited scenarios. */

const SCENARIO: Scenario = {
  id: 'jaipur-easy',
  destination: 'jaipur',
  startsInDays: 3,
  lengthDays: 2,
  currency: 'INR',
  members: [
    { budgetPerPerson: '20000', pace: 'normal', interests: ['history'] },
    { budgetPerPerson: '15000', pace: 'relaxed', interests: ['food'] },
  ],
  categoryBudgets: { stay: '2000', food: '800', local_transport: null, other: null },
  request: 'Forts and food.',
  impossible: false,
};

const trip = { tripId: 't1', ownerId: 'u1', startDate: '2026-12-19', endDate: '2026-12-20' };
const base = { attempt: 1, day: '2026-12-16', startedAt: '2026-12-16T09:00:00.000Z', trip };
const record = { stopReason: 'finished' } as AgentRecord;
const asked = (status: BaselineAsked['answer']['status']) =>
  ({ answer: { status }, requests: {} }) as unknown as BaselineAsked;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'tripwise-results-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the state of a system', () => {
  it('reads the agent’s from its last attempt', () => {
    const attempt = (fields: Partial<AgentAttempt>): AgentAttempt => ({
      ...base,
      retryReason: null,
      record,
      ...fields,
    });
    expect(agentState([])).toBe('not_started');
    expect(agentState([attempt({})])).toBe('done');
    expect(agentState([attempt({ retryReason: 'Groq’s quota ran out.' })])).toBe('retry');
    // The evaluation stopped before the run was read back.
    expect(agentState([attempt({ record: null })])).toBe('retry');
    expect(agentState([attempt({ retryReason: 'quota' }), attempt({ attempt: 2 })])).toBe('done');
  });

  it('reads the baseline’s, which may be answered but not scored yet', () => {
    const attempt = (fields: Partial<BaselineAttempt>): BaselineAttempt => ({
      ...base,
      retryReason: null,
      asked: asked('answered'),
      scored: null,
      ...fields,
    });
    expect(baselineState([])).toBe('not_started');
    expect(baselineState([attempt({ asked: null })])).toBe('retry');
    expect(baselineState([attempt({ retryReason: 'quota' })])).toBe('retry');
    expect(baselineState([attempt({})])).toBe('needs_score');
    expect(baselineState([attempt({ scored: {} as BaselineAttempt['scored'] })])).toBe('done');
    // An answer that could not be used has nothing to score.
    expect(baselineState([attempt({ asked: asked('unusable_answer') })])).toBe('done');
  });
});

describe('scenarioHash', () => {
  it('ignores key order and changes when the scenario does', () => {
    const reordered = Object.fromEntries(Object.entries(SCENARIO).reverse()) as Scenario;
    expect(scenarioHash(reordered)).toBe(scenarioHash(SCENARIO));
    expect(scenarioHash({ ...SCENARIO, request: 'Forts only.' })).not.toBe(scenarioHash(SCENARIO));
  });
});

describe('the results store', () => {
  const results = (): ScenarioResults => ({
    scenarioId: SCENARIO.id,
    scenarioHash: scenarioHash(SCENARIO),
    agent: [{ ...base, retryReason: null, record: null }],
    baseline: [],
  });

  it('writes a whole file and reads it back, leaving no temporary file', () => {
    const store = createResultsStore(path.join(dir, 'runs'));
    expect(store.read(SCENARIO.id)).toBeNull();
    store.write(results());
    expect(store.read(SCENARIO.id)).toEqual(results());
    expect(readdirSync(path.join(dir, 'runs'))).toEqual(['jaipur-easy.json']);
  });

  it('lists every results file by scenario, and ignores other files', () => {
    const store = createResultsStore(dir);
    expect(store.all().size).toBe(0);
    store.write(results());
    store.write({ ...results(), scenarioId: 'kyoto-easy' });
    writeFileSync(path.join(dir, 'notes.txt'), 'not results');
    expect([...store.all().keys()]).toEqual(['jaipur-easy', 'kyoto-easy']);
  });

  it('refuses a file that is not a results file, naming it', () => {
    writeFileSync(path.join(dir, 'jaipur-easy.json'), '{"scenarioId": 3}');
    expect(() => createResultsStore(dir).read('jaipur-easy')).toThrow(/jaipur-easy\.json/);
  });

  it('finds scenarios edited after they ran', () => {
    const store = createResultsStore(dir);
    store.write(results());
    expect(changedScenarios([SCENARIO], store)).toEqual([]);
    expect(changedScenarios([{ ...SCENARIO, lengthDays: 3 }], store)).toEqual(['jaipur-easy']);
    // A scenario that has not run cannot have changed.
    expect(changedScenarios([{ ...SCENARIO, id: 'new-one' }], store)).toEqual([]);
  });
});
