import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequestCounter } from '../../../eval/providers.ts';
import {
  type AgentRecord,
  agentOutcome,
  agentRetryReason,
  askBaselineFor,
  baselineOutcome,
  baselineRetryReason,
  createEvalServices,
  createTripFor,
  type EvalDeps,
  runAgent,
  scoreBaselineFor,
} from '../../../eval/runScenario.ts';
import type { Scenario } from '../../../eval/scenarios.ts';
import { LlmError, type LlmClient } from '../../src/agent/llm.ts';
import { createLogger } from '../../src/lib/logger.ts';
import type { PlaceProvider } from '../../src/providers/places.ts';
import { estimateOnlyRouting } from '../../src/providers/routing.ts';
import type { Services } from '../../src/services/index.ts';
import {
  call,
  hangingLlm,
  lastToolResult,
  scriptedLlm,
  type ScriptStep,
} from '../agent/mockLlm.ts';
import { scriptedWeather } from '../helpers/fakeWeather.ts';
import { createRecordedPlaceProvider } from '../helpers/recordedPlaces.ts';
import { disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/*
 * One scenario, one system, end to end (D84): the app's real services on the test
 * database, a scripted model, recorded map answers. Nothing reaches a live service.
 */

const NOW = new Date('2027-01-10T08:00:00.000Z');

const SCENARIO: Scenario = {
  id: 'kyoto-museums',
  destination: 'kyoto',
  startsInDays: 5,
  lengthDays: 2,
  currency: 'JPY',
  members: [
    { budgetPerPerson: '100000', pace: 'normal', interests: ['museums_art'] },
    { budgetPerPerson: '100000', pace: 'normal', interests: ['history'] },
  ],
  categoryBudgets: { stay: '9000', food: '4000', local_transport: null, other: null },
  request: 'Two museum days, please.',
  impossible: false,
};

const MAP_HOST = 'nominatim.openstreetmap.org';
const GROQ_HOST = 'api.groq.com';

let services: Services | undefined;

beforeEach(resetDatabase);
afterEach(async () => {
  // No run may still be writing when the next test empties the tables.
  await services?.agentRunner.shutdown(1_000);
  services = undefined;
});
afterAll(disconnect);

/** The evaluation's services, with a model and map that count a "request" per call. */
function setup(script: ScriptStep[] | LlmClient) {
  const counter = createRequestCounter();
  const scripted = Array.isArray(script) ? scriptedLlm(...script) : script;
  const llm: LlmClient = {
    model: scripted.model,
    complete: (request) => {
      counter.countRequest(GROQ_HOST);
      return scripted.complete(request);
    },
  };
  const recorded = createRecordedPlaceProvider();
  const places: PlaceProvider = {
    geocode: (query) => recorded.geocode(query),
    search: (search) => {
      counter.countRequest(MAP_HOST);
      return recorded.search(search);
    },
  };
  services = createEvalServices({
    prisma: testPrisma(),
    providers: { places, routing: estimateOnlyRouting, weather: scriptedWeather() },
    llm,
    logger: createLogger({ silent: true }),
  });
  const deps: EvalDeps = { prisma: testPrisma(), services, llm, counter, now: () => NOW };
  return { deps, scripted, counter };
}

/** Searches museums, saves a plan the validator refuses, fixes it, and finishes. */
function planningScript(): ScriptStep[] {
  let museums: { placeId: string }[] = [];
  const item = (index: number, start: string, end: string, travel?: string) => ({
    placeId: museums[index]?.placeId,
    start,
    end,
    outdoor: false,
    ...(travel ? { travelFromPrevious: travel } : {}),
  });
  return [
    call('search_places', { category: 'museum' }),
    (request) => {
      museums = (lastToolResult(request) as { places: { placeId: string }[] }).places;
      // One minute to walk between two museums: the validator refuses it.
      return call('save_draft_plan', {
        days: [
          { dayNo: 1, items: [item(0, '09:00', '10:00'), item(1, '10:01', '11:00', 'walking')] },
        ],
      });
    },
    () =>
      call('save_draft_plan', {
        days: [
          { dayNo: 1, items: [item(0, '09:00', '10:00'), item(1, '13:00', '14:00', 'driving')] },
          { dayNo: 2, items: [item(2, '10:00', '12:00')] },
        ],
      }),
    call('finish', { summary: 'Two museum days.', cannotBeDone: false }),
  ];
}

describe('a trip per system', () => {
  it('gives each system and attempt its own trip, dated from the day of the run', async () => {
    const { deps } = setup([]);
    const agentTrip = await createTripFor(deps, SCENARIO, 'agent', 1);
    const baselineTrip = await createTripFor(deps, SCENARIO, 'baseline', 1);
    expect(agentTrip.tripId).not.toBe(baselineTrip.tripId);
    // 2027-01-10 + 5 days, 2 days long.
    expect(agentTrip).toMatchObject({ startDate: '2027-01-15', endDate: '2027-01-16' });
    const emails = await testPrisma().user.findMany({ select: { email: true } });
    expect(emails.map((user) => user.email).sort()).toEqual([
      'eval-kyoto-museums-agent-1-1@example.invalid',
      'eval-kyoto-museums-agent-1-2@example.invalid',
      'eval-kyoto-museums-baseline-1-1@example.invalid',
      'eval-kyoto-museums-baseline-1-2@example.invalid',
    ]);
  });
});

describe('the agent', () => {
  it('runs as the owner and records how it ended, its last plan and its requests', async () => {
    const { deps } = setup(planningScript());
    const trip = await createTripFor(deps, SCENARIO, 'agent', 1);
    const record = await runAgent(deps, SCENARIO, trip);

    expect(record).toMatchObject({
      stopReason: 'finished',
      error: null,
      llmErrorKind: null,
      stepsUsed: 4,
      inputTokens: 400,
      outputTokens: 200,
      cannotBeDone: false,
      summary: 'Two museum days.',
      plansSaved: 2,
      // Four model calls and one map search, counted for this run only.
      requests: { [GROQ_HOST]: 4, [MAP_HOST]: 1 },
      mapWaitMs: 0,
    });
    // The last version saved, not the first (which had an error).
    expect(record.finalPlan).toMatchObject({ versionNo: 2, items: 3, errors: [] });
    const run = await testPrisma().agentRun.findUniqueOrThrow({ where: { id: record.runId } });
    expect(run.triggeredById).toBe(trip.ownerId);

    expect(agentOutcome(SCENARIO, record)).toEqual({
      scenarioId: 'kyoto-museums',
      impossible: false,
      saidCannotBeDone: false,
      placesNamed: 3,
      placesNotFound: 0,
      planErrors: [],
      ending: 'finished',
      steps: 4,
      wallMs: record.wallMs,
      tokens: 600,
      externalCalls: 5,
    });
    expect(agentRetryReason(record)).toBeNull();
  });

  it('records "cannot be done" from the finish call, with no plan', async () => {
    const { deps } = setup([
      call('finish', { summary: 'The stay alone is over budget.', cannotBeDone: true }),
    ]);
    const record = await runAgent(deps, SCENARIO, await createTripFor(deps, SCENARIO, 'agent', 1));
    expect(record).toMatchObject({ cannotBeDone: true, plansSaved: 0, finalPlan: null });
    expect(agentOutcome({ ...SCENARIO, impossible: true }, record)).toMatchObject({
      impossible: true,
      saidCannotBeDone: true,
      planErrors: null,
      placesNamed: 0,
    });
  });

  it('marks a run ended by Groq’s daily quota to be retried, and not other failures', async () => {
    const quota = setup([
      new LlmError('rate_limited', 'Daily limit.', { retryAfterMs: 1_052_000 }),
    ]);
    const cut = await runAgent(
      quota.deps,
      SCENARIO,
      await createTripFor(quota.deps, SCENARIO, 'agent', 1),
    );
    expect(cut).toMatchObject({ stopReason: 'llm_error', llmErrorKind: 'rate_limited' });
    expect(cut.cannotBeDone).toBeNull();
    expect(agentRetryReason(cut)).toBe("Groq's quota ran out (rate_limited).");

    await services?.agentRunner.shutdown(1_000);
    const auth = setup([new LlmError('auth', 'The key was refused.')]);
    const refused = await runAgent(
      auth.deps,
      SCENARIO,
      await createTripFor(auth.deps, SCENARIO, 'agent', 2),
    );
    expect(refused).toMatchObject({ stopReason: 'llm_error', llmErrorKind: 'auth' });
    expect(agentRetryReason(refused)).toBeNull();
  });

  it('gives the run the app’s 600 s plus 75 s for the evaluation’s map pacing', async () => {
    // Only the timers: the database driver keeps its own.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const silent = hangingLlm();
      const { deps } = setup(silent);
      const trip = await createTripFor(deps, SCENARIO, 'agent', 1);
      const running = runAgent(deps, SCENARIO, trip);
      // Wait (without the fake clock) until the model has been asked: the limit is running.
      while (silent.requests.length === 0) await new Promise((resolve) => setImmediate(resolve));

      await vi.advanceTimersByTimeAsync(600_000);
      expect(await testPrisma().agentRun.count({ where: { status: 'running' } })).toBe(1);
      await vi.advanceTimersByTimeAsync(75_000);
      expect(await running).toMatchObject({
        stopReason: 'time_limit',
        error: 'Reached the time limit of 675 s.',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks a run the evaluation itself cut off to be retried', () => {
    const record = { stopReason: 'server_restart', llmErrorKind: null } as AgentRecord;
    expect(agentRetryReason(record)).toBe('The evaluation stopped during the run.');
    expect(agentRetryReason({ ...record, stopReason: 'server_shutdown' })).toBe(
      'The evaluation stopped during the run.',
    );
    expect(agentRetryReason({ ...record, stopReason: 'step_limit' })).toBeNull();
    expect(agentRetryReason({ ...record, stopReason: 'time_limit' })).toBeNull();
  });
});

describe('the baseline', () => {
  const answer = {
    cannotBeDone: false,
    summary: 'A temple morning.',
    days: [
      {
        dayNo: 1,
        items: [
          { name: 'Kinkaku-ji', start: '09:00', end: '10:30', outdoor: true },
          {
            name: 'A temple the map does not know',
            start: '11:30',
            end: '12:30',
            outdoor: false,
            travelFromPrevious: 'driving',
          },
        ],
      },
    ],
  };

  it('asks, then scores, keeping the question’s requests apart from the lookups', async () => {
    const { deps } = setup([{ content: JSON.stringify(answer) }]);
    const trip = await createTripFor(deps, SCENARIO, 'baseline', 1);
    const asked = await askBaselineFor(deps, SCENARIO, trip);
    expect(asked.answer.status).toBe('answered');
    expect(asked.requests).toEqual({ [GROQ_HOST]: 1 });

    const scored = await scoreBaselineFor(deps, trip, asked);
    expect(scored?.lookupRequests).toEqual({ [MAP_HOST]: 2 });
    expect(scored?.score).toMatchObject({ status: 'plan_saved' });

    expect(baselineOutcome(SCENARIO, asked, scored)).toEqual({
      scenarioId: 'kyoto-museums',
      impossible: false,
      saidCannotBeDone: false,
      placesNamed: 2,
      placesNotFound: 1,
      planErrors: [],
      ending: 'answered',
      steps: 1,
      wallMs: asked.answer.latencyMs,
      tokens: 150,
      // The question only: the lookups are the evaluation's scoring, not the baseline's.
      externalCalls: 1,
    });
  });

  it('scores nothing for an answer it could not use, and refuses an unscored answer', async () => {
    const { deps } = setup([{ content: 'Sorry, I cannot plan this.' }]);
    const trip = await createTripFor(deps, SCENARIO, 'baseline', 1);
    const asked = await askBaselineFor(deps, SCENARIO, trip);
    expect(await scoreBaselineFor(deps, trip, asked)).toBeNull();
    expect(baselineOutcome(SCENARIO, asked, null)).toMatchObject({
      ending: 'unusable_answer',
      planErrors: null,
      placesNamed: 0,
      steps: 1,
    });

    const answered = { ...asked, answer: { ...asked.answer, status: 'answered' as const } };
    expect(() => baselineOutcome(SCENARIO, answered, null)).toThrow(/not been scored yet/);
  });

  it('marks a question cut off by Groq’s quota to be retried, and not other failures', async () => {
    const { deps } = setup([
      new LlmError('rate_limited', 'Daily limit.', { retryAfterMs: 1_052_000 }),
      new LlmError('server', 'Groq is down.'),
    ]);
    const trip = await createTripFor(deps, SCENARIO, 'baseline', 1);
    const quota = await askBaselineFor(deps, SCENARIO, trip);
    expect(baselineRetryReason(quota.answer)).toBe("Groq's quota ran out (rate_limited).");
    expect(baselineOutcome(SCENARIO, quota, null)).toMatchObject({
      ending: 'model_failed',
      steps: 0,
      tokens: null,
    });
    const down = await askBaselineFor(deps, SCENARIO, trip);
    expect(down.answer.errorKind).toBe('server');
    expect(baselineRetryReason(down.answer)).toBeNull();
  });
});
