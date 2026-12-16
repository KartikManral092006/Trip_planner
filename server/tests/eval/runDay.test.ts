import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createRequestCounter } from '../../../eval/providers.ts';
import { createResultsStore, type ResultsStore } from '../../../eval/results.ts';
import { agentRunsToday, type DayDeps, runDay, scenarioOrder } from '../../../eval/runDay.ts';
import { createEvalServices } from '../../../eval/runScenario.ts';
import type { Scenario } from '../../../eval/scenarios.ts';
import { evalAgentSettings } from '../../../eval/providers.ts';
import { LlmError, type LlmClient, type LlmReply } from '../../src/agent/llm.ts';
import { createPrismaClient } from '../../src/db.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import type { PlaceProvider } from '../../src/providers/places.ts';
import { estimateOnlyRouting } from '../../src/providers/routing.ts';
import type { Services } from '../../src/services/index.ts';
import { scriptedWeather } from '../helpers/fakeWeather.ts';
import { createRecordedPlaceProvider } from '../helpers/recordedPlaces.ts';
import { disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/*
 * A day of the evaluation (D85) on the test database: the real services, a fake model
 * that answers the baseline (no tools) and the agent (finish at once), and recorded map
 * answers. Nothing reaches a live service.
 */

const DAY_MS = 86_400_000;

const scenario = (id: string, fields: Partial<Scenario> = {}): Scenario => ({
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
  impossible: false,
  ...fields,
});
const SCENARIOS = [scenario('kyoto-a'), scenario('kyoto-b'), scenario('kyoto-c')];

const BASELINE_ANSWER = JSON.stringify({
  cannotBeDone: false,
  summary: 'A temple morning.',
  days: [
    { dayNo: 1, items: [{ name: 'Kinkaku-ji', start: '09:00', end: '10:30', outdoor: true }] },
  ],
});

function reply(fields: Partial<LlmReply>): LlmReply {
  return {
    content: null,
    reasoning: null,
    toolCalls: [],
    finishReason: 'stop',
    usage: { inputTokens: 100, outputTokens: 50, cachedTokens: null, reasoningTokens: null },
    ...fields,
  };
}

/** Answers the baseline with one temple and lets the agent finish at once. */
function fakeModel() {
  const calls = { agent: 0, baseline: 0 };
  const failures: { agent: LlmError[]; baseline: LlmError[] } = { agent: [], baseline: [] };
  const llm: LlmClient = {
    model: 'fake-model',
    complete(request) {
      const system = request.tools.length === 0 ? 'baseline' : 'agent';
      calls[system] += 1;
      const failure = failures[system].shift();
      if (failure) return Promise.reject(failure);
      return Promise.resolve(
        system === 'baseline'
          ? reply({ content: BASELINE_ANSWER })
          : reply({
              finishReason: 'tool_calls',
              toolCalls: [
                {
                  id: `call_${calls.agent}`,
                  name: 'finish',
                  arguments: JSON.stringify({ summary: 'Done.', cannotBeDone: false }),
                },
              ],
            }),
      );
    },
  };
  return { llm, calls, failures };
}

let dir: string;
let store: ResultsStore;
let services: Services | undefined;

beforeEach(async () => {
  await resetDatabase();
  dir = mkdtempSync(path.join(tmpdir(), 'tripwise-day-'));
  store = createResultsStore(dir);
});
afterEach(async () => {
  await services?.agentRunner.shutdown(1_000);
  services = undefined;
  rmSync(dir, { recursive: true, force: true });
});
afterAll(disconnect);

function setup(options: { places?: PlaceProvider; mainPrisma?: DayDeps['mainPrisma'] } = {}) {
  const model = fakeModel();
  let mapDown = false;
  const recorded = options.places ?? createRecordedPlaceProvider();
  const places: PlaceProvider = {
    geocode: (query) => recorded.geocode(query),
    search: (search) =>
      mapDown
        ? Promise.reject(new ProviderError('nominatim', 'busy', 'Too many requests are queued.'))
        : recorded.search(search),
  };
  services = createEvalServices({
    prisma: testPrisma(),
    providers: { places, routing: estimateOnlyRouting, weather: scriptedWeather() },
    llm: model.llm,
    logger: createLogger({ silent: true }),
    // The runner's own cap counts real days; the evaluation's cap is the one tested here.
    agentSettings: { ...evalAgentSettings(), runsPerDay: 100, runsPerUserPerDay: 100 },
  });
  const lines: string[] = [];
  let stop = false;
  const deps = (daysLater = 0): DayDeps => ({
    prisma: testPrisma(),
    services: services as Services,
    llm: model.llm,
    counter: createRequestCounter(),
    mainPrisma: options.mainPrisma ?? testPrisma(),
    store,
    log: (line) => lines.push(line),
    now: () => new Date(Date.now() + daysLater * DAY_MS),
    stopRequested: () => stop,
  });
  return {
    ...model,
    deps,
    lines,
    setMapDown: (down: boolean) => {
      mapDown = down;
    },
    requestStop: () => {
      stop = true;
    },
  };
}

describe('scenarioOrder', () => {
  const ids = Array.from({ length: 10 }, (_, index) => `scenario-${index}`);

  it('shuffles the same way every time, whatever order the file lists them in', () => {
    const order = scenarioOrder(ids);
    expect(order).not.toEqual(ids);
    expect([...order].sort()).toEqual([...ids].sort());
    expect(scenarioOrder([...ids].reverse())).toEqual(order);
    expect(scenarioOrder(ids, 1)).not.toEqual(order);
  });
});

describe('runDay', () => {
  it('runs two scenarios a day, each by the baseline then the agent, and saves everything', async () => {
    const { deps, calls } = setup();
    const summary = await runDay(deps(), SCENARIOS);
    expect(summary).toMatchObject({
      runsBefore: { evaluation: 0, app: 0 },
      agentRunsStarted: 2,
      stoppedBecause: null,
    });
    const [first, second] = scenarioOrder(SCENARIOS.map((s) => s.id));
    expect(summary.done).toEqual([
      `${first} baseline: answered, plan_saved`,
      `${first} agent: finished`,
      `${second} baseline: answered, plan_saved`,
      `${second} agent: finished`,
    ]);
    expect(calls).toEqual({ agent: 2, baseline: 2 });

    const saved = store.read(first as string);
    expect(saved?.agent).toHaveLength(1);
    expect(saved?.agent[0]).toMatchObject({ attempt: 1, retryReason: null });
    expect(saved?.agent[0]?.record?.stopReason).toBe('finished');
    expect(saved?.baseline[0]?.scored?.score.status).toBe('plan_saved');
    // Each system planned on its own trip.
    expect(saved?.agent[0]?.trip.tripId).not.toBe(saved?.baseline[0]?.trip.tripId);
  });

  it('does nothing more that day, and carries on the next', async () => {
    const { deps, calls } = setup();
    await runDay(deps(), SCENARIOS);
    const again = await runDay(deps(), SCENARIOS);
    expect(again).toMatchObject({ runsBefore: { evaluation: 2 }, agentRunsStarted: 0, done: [] });
    expect(calls).toEqual({ agent: 2, baseline: 2 });

    const tomorrow = await runDay(deps(1), SCENARIOS);
    expect(tomorrow.agentRunsStarted).toBe(1);
    expect(calls).toEqual({ agent: 3, baseline: 3 });
    expect(store.all().size).toBe(3);
  });

  it('counts the app’s own runs today, since both use the same Groq quota', async () => {
    const { deps } = setup();
    await runDay({ ...deps(), runsPerDay: 1 }, SCENARIOS);
    // A second client on the same database stands in for the app's: its run counts too.
    const app = createPrismaClient(inject('databaseUrl'));
    try {
      expect(
        await agentRunsToday({ evalPrisma: testPrisma(), mainPrisma: app, now: new Date() }),
      ).toEqual({ evaluation: 1, app: 1 });
      const day = await runDay({ ...deps(), mainPrisma: app, runsPerDay: 3 }, SCENARIOS);
      // 3 − 1 (evaluation) − 1 (app) = 1 run left.
      expect(day.agentRunsStarted).toBe(1);
    } finally {
      await app.$disconnect();
    }
  });

  it('starts no baseline question when the agent cannot run the same day', async () => {
    const { deps, calls } = setup();
    expect(await runDay({ ...deps(), runsPerDay: 0 }, SCENARIOS)).toMatchObject({ done: [] });
    expect(calls).toEqual({ agent: 0, baseline: 0 });
  });

  it('stops the day when Groq’s quota runs out, and retries that attempt on another day', async () => {
    const { deps, failures, calls } = setup();
    failures.agent.push(new LlmError('rate_limited', 'Daily limit.', { retryAfterMs: 1_052_000 }));
    const today = await runDay(deps(), SCENARIOS);
    expect(today.stoppedBecause).toBe("Groq's quota ran out (rate_limited).");
    expect(today.agentRunsStarted).toBe(1);
    const [first] = scenarioOrder(SCENARIOS.map((s) => s.id));

    await runDay(deps(1), SCENARIOS);
    const saved = store.read(first as string);
    expect(saved?.agent.map((attempt) => attempt.retryReason)).toEqual([
      "Groq's quota ran out (rate_limited).",
      null,
    ]);
    // The retry has a trip of its own; the baseline was not asked again.
    expect(saved?.agent[1]?.trip.tripId).not.toBe(saved?.agent[0]?.trip.tripId);
    expect(saved?.baseline).toHaveLength(1);
    // Day 2's two runs: the retry, then one new scenario (its baseline: the second question).
    expect(calls).toEqual({ agent: 3, baseline: 2 });
  });

  it('keeps an answer when the map fails, and scores it later without asking again', async () => {
    const { deps, calls, setMapDown } = setup();
    setMapDown(true);
    const today = await runDay(deps(), SCENARIOS);
    expect(today.stoppedBecause).toMatch(/^The nominatim service failed \(busy\)/);
    expect(today.agentRunsStarted).toBe(0);
    expect(calls).toEqual({ agent: 0, baseline: 1 });

    setMapDown(false);
    const later = await runDay(deps(), SCENARIOS);
    const [first] = scenarioOrder(SCENARIOS.map((s) => s.id));
    expect(later.done[0]).toBe(`${first} baseline: scored (plan_saved)`);
    // Asked once for the first scenario, then once more for the second.
    expect(calls).toEqual({ agent: 2, baseline: 2 });
    expect(store.read(first as string)?.baseline).toHaveLength(1);
  });

  it('closes an attempt the evaluation left unfinished, and tries again', async () => {
    const { deps } = setup();
    const [first] = scenarioOrder(SCENARIOS.map((s) => s.id));
    await runDay({ ...deps(), runsPerDay: 1 }, SCENARIOS);
    const saved = store.read(first as string);
    if (!saved?.agent[0]) throw new Error('expected an agent attempt');
    // As if the process had died during the run.
    saved.agent[0].record = null;
    store.write(saved);

    await runDay(deps(1), SCENARIOS);
    expect(store.read(first as string)?.agent.map((attempt) => attempt.retryReason)).toEqual([
      'The evaluation stopped before the attempt was read back.',
      null,
    ]);
  });

  it('starts nothing new once the human has pressed Ctrl-C', async () => {
    const { deps, requestStop, calls } = setup();
    requestStop();
    expect(await runDay(deps(), SCENARIOS)).toMatchObject({
      stoppedBecause: 'Stopped by the human (Ctrl-C).',
      done: [],
    });
    expect(calls).toEqual({ agent: 0, baseline: 0 });
  });

  it('refuses to go on when a scenario was edited after it ran', async () => {
    const { deps } = setup();
    await runDay({ ...deps(), runsPerDay: 1 }, SCENARIOS);
    const [first] = scenarioOrder(SCENARIOS.map((s) => s.id));
    const edited = SCENARIOS.map((s) => (s.id === first ? { ...s, lengthDays: 3 } : s));
    await expect(runDay(deps(1), edited)).rejects.toThrow(
      `These scenarios were edited after they ran: ${first}.`,
    );
  });
});
