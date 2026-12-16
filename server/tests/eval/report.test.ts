import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BaselineAnswer, BaselineScore } from '../../../eval/baseline.ts';
import { buildReport, collect, writeReport } from '../../../eval/report.ts';
import type { ScenarioResults } from '../../../eval/results.ts';
import type { AgentRecord, BaselineAsked, BaselineScored } from '../../../eval/runScenario.ts';
import type { Scenario } from '../../../eval/scenarios.ts';
import type { StoredReport } from '../../src/planning/report.ts';

/*
 * The evaluation's report (D85) on hand-made results whose numbers are worked out below.
 *
 *   s1 (possible)    agent: a quota cut-off, then a valid plan of 3 places (one travel
 *                    time estimated); baseline: a valid plan, 1 of its 2 names not found
 *   s2 (impossible)  agent: said "cannot be done"; baseline: answered, not scored yet
 *   s3 (possible)    not started
 *   old-one          results for a scenario no longer in the file
 */

const scenario = (id: string, impossible = false): Scenario => ({
  id,
  destination: 'kyoto',
  startsInDays: 5,
  lengthDays: 2,
  currency: 'JPY',
  members: [
    { budgetPerPerson: '100000', pace: 'normal', interests: ['spiritual'] },
    { budgetPerPerson: '100000', pace: 'normal', interests: ['nature'] },
  ],
  categoryBudgets: { stay: '9000', food: '4000', local_transport: null, other: null },
  request: 'A temple morning.',
  impossible,
});
const SCENARIOS = [scenario('s1'), scenario('s2', true), scenario('s3')];

const trip = { tripId: 't', ownerId: 'u', startDate: '2026-12-21', endDate: '2026-12-22' };
const attempt = (day: string, number = 1) => ({
  attempt: number,
  day,
  startedAt: `${day}T09:00:00.000Z`,
  trip,
});

function agentRecord(fields: Partial<AgentRecord>): AgentRecord {
  return {
    runId: 'r',
    stopReason: 'finished',
    error: null,
    llmErrorKind: null,
    stepsUsed: 6,
    inputTokens: 30_000,
    outputTokens: 3_000,
    wallMs: 400_000,
    mapWaitMs: 0,
    requests: { 'api.groq.com': 6 },
    cannotBeDone: false,
    summary: 'Done.',
    plansSaved: 0,
    finalPlan: null,
    ...fields,
  };
}

const usage = {
  inputTokens: 3_000,
  outputTokens: 1_500,
  cachedTokens: null,
  reasoningTokens: null,
};
function asked(cannotBeDone = false): BaselineAsked {
  const answer: BaselineAnswer = {
    status: 'answered',
    plan: { cannotBeDone, summary: '', days: [] },
    problems: [],
    errorKind: null,
    text: '{}',
    model: 'fake-model',
    usage,
    finishReason: 'stop',
    latencyMs: 20_000,
    waitedMs: 0,
  };
  return { answer, requests: { 'api.groq.com': 1 } };
}

const report: StoredReport = {
  errors: [],
  warnings: [],
  totals: {
    currency: 'JPY',
    tripDays: 2,
    categoriesPerPerson: '26000',
    knownItemCostsPerPerson: '0',
    totalPerPerson: '26000',
    isLowerBound: true,
    lowestMemberBudget: '100000',
    withinBudget: true,
  },
  validatedAt: '2026-12-16T09:00:00.000Z',
};
const place = (name: string, found: boolean) => ({
  dayNo: 1,
  position: 1,
  name,
  found,
  placeId: found ? 'p' : null,
  matchedName: found ? name : null,
  matchedAddress: found ? 'Kyoto' : null,
});
const score: BaselineScore = {
  status: 'plan_saved',
  cannotBeDone: false,
  places: [place('Kinkaku-ji', true), place('Unknown Temple', false)],
  planId: 'p1',
  versionNo: 1,
  report,
};
const scored: BaselineScored = { score, lookupRequests: {}, mapWaitMs: 15_000 };

const QUOTA = "Groq's quota ran out (rate_limited).";
const RESULTS = new Map<string, ScenarioResults>([
  [
    's1',
    {
      scenarioId: 's1',
      scenarioHash: 'h',
      agent: [
        {
          ...attempt('2026-12-16'),
          retryReason: QUOTA,
          record: agentRecord({ stopReason: 'llm_error', llmErrorKind: 'rate_limited' }),
        },
        {
          ...attempt('2026-12-17', 2),
          retryReason: null,
          record: agentRecord({
            mapWaitMs: 30_000,
            plansSaved: 2,
            finalPlan: {
              planId: 'p2',
              versionNo: 2,
              items: 3,
              errors: [],
              warnings: ['estimated_travel_time', 'unknown_cost'],
            },
          }),
        },
      ],
      baseline: [{ ...attempt('2026-12-16'), retryReason: null, asked: asked(), scored }],
    },
  ],
  [
    's2',
    {
      scenarioId: 's2',
      scenarioHash: 'h',
      agent: [
        {
          ...attempt('2026-12-16'),
          retryReason: null,
          record: agentRecord({ cannotBeDone: true, stepsUsed: 2, wallMs: 60_000 }),
        },
      ],
      baseline: [{ ...attempt('2026-12-16'), retryReason: null, asked: asked(), scored: null }],
    },
  ],
  ['old-one', { scenarioId: 'old-one', scenarioHash: 'h', agent: [], baseline: [] }],
]);

describe('collect', () => {
  it('counts only the attempts that count, and says what is left', () => {
    const collected = collect(SCENARIOS, RESULTS);
    expect(collected.states).toEqual({
      agent: { done: 2, retry: 0, needs_score: 0, not_started: 1 },
      baseline: { done: 1, retry: 0, needs_score: 1, not_started: 1 },
    });
    expect(collected.outcomes.agent.map((outcome) => outcome.scenarioId)).toEqual(['s1', 's2']);
    expect(collected.outcomes.baseline.map((outcome) => outcome.scenarioId)).toEqual(['s1']);
    expect(collected.notCounted).toEqual({ agent: { [QUOTA]: 1 }, baseline: {} });
    expect(collected.days).toEqual(['2026-12-16', '2026-12-17']);
    // Agent pacing waits 30 s (s1) and 0 s (s2): median 15 s.
    expect(collected.mapWaitMs).toMatchObject({ n: 2, median: 15_000, max: 30_000 });
    expect(collected.travelEstimates).toEqual({
      agent: { plans: 1, withEstimate: 1 },
      baseline: { plans: 1, withEstimate: 0 },
    });
    expect(collected.baselineModels).toEqual(['fake-model']);
    expect(collected.unknownResults).toEqual(['old-one']);
  });
});

describe('buildReport', () => {
  const built = buildReport({
    scenarios: SCENARIOS,
    results: RESULTS,
    generatedAt: new Date('2026-12-18T07:30:00.000Z'),
    model: 'openai/gpt-oss-120b',
  });
  const { markdown } = built;

  it('says how much has run, what was not counted, and that results are partial', () => {
    expect(built.day).toBe('2026-12-18');
    expect(markdown).toContain('# Tripwise evaluation report, 2026-12-18');
    expect(markdown).toContain('Scenarios in the file: 3, of which 1 impossible.');
    expect(markdown).toContain('| Counted | 2 | 1 |');
    expect(markdown).toContain('| Answered, not scored yet | – | 1 |');
    expect(markdown).toContain(
      "Attempts not counted (D84). Agent: 1 × Groq's quota ran out (rate_limited). Baseline: none.",
    );
    expect(markdown).toContain('Counted attempts ran from 2026-12-16 to 2026-12-17 (UTC).');
    // Both systems counted only s1.
    expect(markdown).toContain("**Partial results:** 1 of 3 scenarios have both systems' results.");
    expect(markdown).toContain('Left out: results for scenarios no longer in the file (old-one).');
  });

  it('gives the valid-plan rates with their intervals, strict first', () => {
    // Possible scenarios with a counted attempt: s1 for both. The agent's plan is valid;
    // the baseline's has a name not found, so it is valid only by the validator.
    const strict = markdown.indexOf('Strict (the headline)');
    const validatorOnly = markdown.indexOf("Validator only (PLAN.md's wording)");
    expect(strict).toBeGreaterThan(-1);
    expect(validatorOnly).toBeGreaterThan(strict);
    const strictPart = markdown.slice(strict, validatorOnly);
    expect(strictPart).toContain('| Agent | 100.0% | 1 of 1 | 100.0% to 100.0% |');
    expect(strictPart).toContain('| Baseline | 0.0% | 0 of 1 | 0.0% to 0.0% |');
    expect(strictPart).toContain(
      '| Difference (agent − baseline) | +100.0 points | 1 scenario run by both |',
    );
    expect(markdown.slice(validatorOnly)).toContain('| Baseline | 100.0% | 1 of 1 |');
  });

  it('states the agent’s places as zero by construction and pools the baseline’s', () => {
    expect(markdown).toContain(
      '- Agent: 0 by construction. It can only use places the map returned (3 places in its final plans).',
    );
    expect(markdown).toContain('- Baseline: 50.0% (1 of 2 names, in 1 plan)');
    expect(markdown).toContain('- Name matching: TBD (not yet checked).');
  });

  it('reports "cannot be done", run endings, pacing and estimated travel times', () => {
    // s2: the agent said so; every result the same, so the note points to Wilson.
    expect(markdown).toMatch(
      /\| Agent \| 100\.0% \| 1 of 1 \| 100\.0% to 100\.0% \| .* \| all the same \|/,
    );
    expect(markdown).toContain('| finished | 2 | 100.0% |');
    expect(markdown).toContain('median 15.0 s, largest 30.0 s per run');
    expect(markdown).toContain('agent 1 of 1, baseline 0 of 1');
    expect(markdown).toContain('TBD (not yet rated)');
    // The same credits as the app's footer, with OpenStreetMap's link.
    expect(markdown).toContain(
      'Map data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)',
    );
    expect(markdown).toContain('Weather data by Open-Meteo.com');
  });

  it('gives the same numbers as JSON', () => {
    const json = JSON.parse(JSON.stringify(built.json)) as {
      metrics: { validPlan: { strict: { agent: { count: number; n: number } } } };
      notCounted: unknown;
    };
    expect(json.metrics.validPlan.strict.agent).toMatchObject({ count: 1, n: 1 });
    expect(json.notCounted).toEqual({ agent: { [QUOTA]: 1 }, baseline: {} });
  });

  it('writes report-<day>.md and .json', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tripwise-report-'));
    try {
      const files = writeReport(dir, built);
      expect(readdirSync(dir).sort()).toEqual(['report-2026-12-18.json', 'report-2026-12-18.md']);
      expect(readFileSync(files.markdown, 'utf8')).toBe(markdown);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("buildReport with the human's ratings and place checks (D86)", () => {
  const withHuman = buildReport({
    scenarios: SCENARIOS,
    results: RESULTS,
    generatedAt: new Date('2026-12-18T07:30:00.000Z'),
    model: 'openai/gpt-oss-120b',
    human: {
      ratings: {
        ratings: [
          { scenarioId: 's1', system: 'agent', rating: 4 },
          { scenarioId: 's1', system: 'baseline', rating: 2 },
        ],
        onSheet: 30,
      },
      placeChecks: {
        checks: [
          { kind: 'match', right: true },
          { kind: 'miss', finding: 'on_map' },
          { kind: 'miss', finding: 'nowhere' },
        ],
        unsure: 1,
        onSheet: 30,
      },
    },
  });
  const { markdown } = withHuman;

  it('gives the counts, median and mean per system, and the paired difference', () => {
    expect(markdown).toContain('Rated so far: 2 of 30 plans on the sheet, blind');
    expect(markdown).toContain(
      '| Agent | 1 | 0 | 0 | 0 | 1 | 0 | 4 | 4 | 4.00 to 4.00 (all the same) |',
    );
    expect(markdown).toContain(
      '| Baseline | 1 | 0 | 1 | 0 | 0 | 0 | 2 | 2 | 2.00 to 2.00 (all the same) |',
    );
    expect(markdown).toContain(
      'Difference (agent − baseline), on the 1 scenario rated for both: +2.00; bootstrap 95% ' +
        '+2.00 to +2.00, resampling the pairs (all the same).',
    );
    expect(markdown).not.toContain('TBD (not yet rated)');
  });

  it('gives the share of wrong matches and of names the lookup missed', () => {
    expect(markdown).toContain(
      '- Name matching, checked by hand (D86): 4 of 30 places on the sheet have a verdict; ' +
        '1 marked unsure is left out.',
    );
    // 0 of 1 wrong; Wilson for 0/1 is [0, 0.7935].
    expect(markdown).toContain('  - Wrong matches: 0.0% (0 of 1); Wilson 95% 0.0% to 79.3%.');
    expect(markdown).toContain(
      '  - Names not found that are on the map after all: 50.0% (1 of 2);',
    );
    expect(markdown).toContain('0 exist but are not on the map, and 1 were found nowhere.');
  });

  it('says how much the human has done in the JSON', () => {
    expect((withHuman.json as { human: unknown }).human).toEqual({
      ratings: { rated: 2, onSheet: 30 },
      placeChecks: { checked: 3, unsure: 1, onSheet: 30 },
    });
  });
});
