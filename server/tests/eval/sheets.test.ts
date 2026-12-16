import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BaselinePlace, BaselinePlan } from '../../../eval/baseline.ts';
import { createRequestCounter } from '../../../eval/providers.ts';
import type { AgentAttempt, BaselineAttempt, ScenarioResults } from '../../../eval/results.ts';
import {
  type AgentRecord,
  askBaselineFor,
  createEvalServices,
  createTripFor,
  scoreBaselineFor,
} from '../../../eval/runScenario.ts';
import type { Scenario } from '../../../eval/scenarios.ts';
import {
  drawSheets,
  loadPlaceLinks,
  loadRatedPlans,
  loadSavedPlan,
  markdownText,
  osmUrl,
  planFromBaseline,
  readSheetKey,
  renderPlaceSheet,
  renderRatingSheet,
  type SheetDay,
  type SheetKey,
  unfinishedScenarios,
  writeSheetKey,
} from '../../../eval/sheets.ts';
import type { LlmClient } from '../../src/agent/llm.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { estimateOnlyRouting } from '../../src/providers/routing.ts';
import type { Services } from '../../src/services/index.ts';
import { scriptedWeather } from '../helpers/fakeWeather.ts';
import { createRecordedPlaceProvider } from '../helpers/recordedPlaces.ts';
import { disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/*
 * The human's sheets (D86): the seeded draw, the key file, what the sheets show, and
 * reading the plans back from the database.
 */

const NOW = new Date('2026-12-30T10:00:00.000Z');

const scenario = (id: string, fields: Partial<Scenario> = {}): Scenario => ({
  id,
  destination: 'kyoto',
  startsInDays: 5,
  lengthDays: 2,
  currency: 'JPY',
  members: [
    { budgetPerPerson: '100000', pace: 'normal', interests: ['spiritual'] },
    { budgetPerPerson: null, pace: 'relaxed', interests: ['nature', 'museums_art'] },
  ],
  categoryBudgets: { stay: '9000', food: '4000', local_transport: null, other: null },
  request: 'A temple morning.',
  impossible: false,
  ...fields,
});

const trip = { tripId: 't', ownerId: 'u', startDate: '2026-12-21', endDate: '2026-12-22' };
const base = (attempt: number) => ({
  attempt,
  day: '2026-12-16',
  startedAt: '2026-12-16T09:00:00.000Z',
  trip,
  retryReason: null,
});

function agentRecord(planItems: number, planId = 'agent-plan'): AgentRecord {
  return {
    runId: 'r',
    stopReason: 'finished',
    error: null,
    llmErrorKind: null,
    stepsUsed: 6,
    inputTokens: 1,
    outputTokens: 1,
    wallMs: 1,
    mapWaitMs: 0,
    requests: {},
    cannotBeDone: false,
    summary: 'Done.',
    plansSaved: planItems > 0 ? 1 : 0,
    finalPlan:
      planItems > 0 ? { planId, versionNo: 1, items: planItems, errors: [], warnings: [] } : null,
  };
}

const PLAN_DAYS: BaselinePlan['days'] = [
  {
    dayNo: 1,
    items: [
      {
        name: 'Kinkaku-ji',
        start: '09:00',
        end: '10:30',
        outdoor: true,
        travelFromPrevious: undefined,
      },
      {
        name: 'Ryoan-ji',
        start: '11:00',
        end: '12:00',
        outdoor: false,
        travelFromPrevious: 'walking',
      },
    ],
  },
];

const found = (name: string): BaselinePlace => ({
  dayNo: 1,
  position: 1,
  name,
  found: true,
  placeId: `place-${name}`,
  matchedName: `${name} (map)`,
  matchedAddress: 'Kyoto, Japan',
});
const missed = (name: string): BaselinePlace => ({
  dayNo: 1,
  position: 2,
  name,
  found: false,
  placeId: null,
  matchedName: null,
  matchedAddress: null,
});

function baselineAttempt(
  options: {
    places?: BaselinePlace[];
    status?: 'answered' | 'unusable_answer';
    scored?: boolean;
  } = {},
): BaselineAttempt {
  const status = options.status ?? 'answered';
  return {
    ...base(1),
    asked: {
      answer: {
        status,
        plan: status === 'answered' ? { cannotBeDone: false, summary: '', days: PLAN_DAYS } : null,
        problems: [],
        errorKind: null,
        text: '{}',
        model: 'fake-model',
        usage: null,
        finishReason: 'stop',
        latencyMs: 1,
        waitedMs: 0,
      },
      requests: {},
    },
    scored:
      status === 'answered' && options.scored !== false
        ? {
            score: {
              status: 'plan_saved',
              cannotBeDone: false,
              places: options.places ?? [found('Kinkaku-ji'), missed('Ryoan-ji')],
              planId: 'baseline-plan',
              versionNo: 1,
              report: null,
            },
            lookupRequests: {},
            mapWaitMs: 0,
          }
        : null,
  };
}

const resultsOf = (
  id: string,
  agent: AgentAttempt[],
  baseline: BaselineAttempt[],
): ScenarioResults => ({ scenarioId: id, scenarioHash: 'h', agent, baseline });

/** Both systems done; the agent saved a plan unless agentItems is 0. */
const done = (id: string, fields: { agentItems?: number; baseline?: BaselineAttempt } = {}) =>
  resultsOf(
    id,
    [{ ...base(1), record: agentRecord(fields.agentItems ?? 3, `plan-${id}`) }],
    [fields.baseline ?? baselineAttempt()],
  );

const IDS = Array.from({ length: 20 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`);
const SCENARIOS = [
  ...IDS.map((id) => scenario(id)),
  scenario('impossible-one', { impossible: true }),
  scenario('no-agent-plan'),
  scenario('no-baseline-plan'),
];
const RESULTS = new Map<string, ScenarioResults>([
  ...IDS.map((id) => [id, done(id)] as const),
  ['impossible-one', done('impossible-one')],
  ['no-agent-plan', done('no-agent-plan', { agentItems: 0 })],
  [
    'no-baseline-plan',
    done('no-baseline-plan', { baseline: baselineAttempt({ status: 'unusable_answer' }) }),
  ],
]);
const codes = (letter: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${letter}${String(i + 1).padStart(2, '0')}`);

describe('drawSheets: the plans to rate', () => {
  const key = drawSheets({ scenarios: SCENARIOS, results: RESULTS, createdAt: NOW });

  it('draws 15 possible scenarios where both systems saved a plan, and rates both plans', () => {
    expect(key.eligible.scenarios).toBe(20);
    expect(key.ratings.map((rated) => rated.code)).toEqual(codes('R', 30));
    expect(key.ratings.every((rated) => IDS.includes(rated.scenarioId))).toBe(true);
    const first = key.ratings.slice(0, 15);
    const second = key.ratings.slice(15);
    // Each request once in each half, by the other system the second time.
    expect(new Set(first.map((rated) => rated.scenarioId)).size).toBe(15);
    expect(new Set(second.map((rated) => rated.scenarioId))).toEqual(
      new Set(first.map((rated) => rated.scenarioId)),
    );
    for (const rated of first)
      expect(second.find((other) => other.scenarioId === rated.scenarioId)?.system).not.toBe(
        rated.system,
      );
    // The agent's plan comes first for 8 of the 15 (half, rounded up).
    expect(first.filter((rated) => rated.system === 'agent')).toHaveLength(8);
  });

  it('never shows the same request twice in a row, across the middle either', () => {
    for (let n = 2; n <= 20; n++) {
      const some = IDS.slice(0, n);
      const order = drawSheets({
        scenarios: some.map((id) => scenario(id)),
        results: new Map(some.map((id) => [id, done(id)])),
        createdAt: NOW,
      }).ratings.map((rated) => rated.scenarioId);
      order.forEach((id, i) => {
        if (i > 0) expect(id, `with ${n} scenarios, at ${i + 1}`).not.toBe(order[i - 1]);
      });
    }
  });

  it('takes every eligible scenario when there are fewer than 15', () => {
    const some = IDS.slice(0, 3);
    const small = drawSheets({
      scenarios: some.map((id) => scenario(id)),
      results: new Map(some.map((id) => [id, done(id)])),
      createdAt: NOW,
    });
    expect(small.ratings).toHaveLength(6);
    expect(small.ratings.slice(0, 3).filter((rated) => rated.system === 'agent')).toHaveLength(2);
  });

  it('draws the same whatever order the scenarios and results come in', () => {
    const reversed = drawSheets({
      scenarios: [...SCENARIOS].reverse(),
      results: new Map([...RESULTS].reverse()),
      createdAt: NOW,
    });
    expect(reversed).toEqual(key);
  });

  it('uses the attempt that counts', () => {
    const retried = resultsOf(
      's01',
      [
        { ...base(1), retryReason: "Groq's quota ran out.", record: agentRecord(0) },
        { ...base(2), record: agentRecord(4, 'plan-2') },
      ],
      [baselineAttempt()],
    );
    const drawn = drawSheets({
      scenarios: [scenario('s01')],
      results: new Map([['s01', retried]]),
      createdAt: NOW,
    });
    expect(drawn.ratings.find((rated) => rated.system === 'agent')?.attempt).toBe(2);
  });

  it('refuses while a scenario is unfinished', () => {
    const scenarios = [scenario('a'), scenario('b'), scenario('c')];
    const partial = new Map([
      ['a', done('a')],
      ['c', done('c', { baseline: baselineAttempt({ scored: false }) })],
    ]);
    // b has not run; c's answer is not scored yet.
    expect(unfinishedScenarios(scenarios, partial)).toEqual(['b', 'c']);
    expect(() => drawSheets({ scenarios, results: partial, createdAt: NOW })).toThrow(
      /2 scenario\(s\) are not finished/,
    );
  });
});

describe('drawSheets: the places to check', () => {
  it('draws 15 matches and 15 names not found, each name once per city', () => {
    // Every scenario names Kinkaku-ji (found) and Ryoan-ji (not found), plus its own two.
    // s02 writes Kinkaku-ji differently; j1 is in Jaipur, so its names count again.
    const scenarios = [...IDS.map((id) => scenario(id)), scenario('j1', { destination: 'jaipur' })];
    const places = (id: string) => [
      found(id === 's02' ? '  KINKAKU-JI ' : 'Kinkaku-ji'),
      found(`Temple ${id}`),
      missed(`Ghost ${id}`),
      missed('Ryoan-ji'),
    ];
    const key = drawSheets({
      scenarios,
      results: new Map(
        scenarios.map((s) => [
          s.id,
          done(s.id, { baseline: baselineAttempt({ places: places(s.id) }) }),
        ]),
      ),
      createdAt: NOW,
    });
    // Matches: Kyoto's Kinkaku-ji and 20 temples, Jaipur's Kinkaku-ji and 1 temple: 23.
    // Not found: Kyoto's Ryoan-ji and 20 ghosts, Jaipur's Ryoan-ji and 1 ghost: 23.
    expect(key.eligible).toMatchObject({ matches: 23, misses: 23 });
    expect(key.places.map((place) => place.code)).toEqual(codes('P', 30));
    expect(key.places.slice(0, 15).every((place) => place.kind === 'match')).toBe(true);
    expect(key.places.slice(15).every((place) => place.kind === 'miss')).toBe(true);
    const names = key.places.map(
      (place) => `${place.destination} ${place.kind} ${place.name.trim().toLowerCase()}`,
    );
    expect(new Set(names).size).toBe(30);
    // Drawn with a seed: the same again.
    expect(
      drawSheets({
        scenarios: [...scenarios].reverse(),
        results: new Map(
          scenarios.map((s) => [
            s.id,
            done(s.id, { baseline: baselineAttempt({ places: places(s.id) }) }),
          ]),
        ),
        createdAt: NOW,
      }).places,
    ).toEqual(key.places);
  });

  it('takes all there are when fewer, matches first', () => {
    const key = drawSheets({
      scenarios: [scenario('s01')],
      results: new Map([
        [
          's01',
          done('s01', {
            baseline: baselineAttempt({ places: [found('A'), missed('C'), found('B')] }),
          }),
        ],
      ]),
      createdAt: NOW,
    });
    expect(key.places.map((place) => [place.code, place.kind])).toEqual([
      ['P01', 'match'],
      ['P02', 'match'],
      ['P03', 'miss'],
    ]);
  });
});

describe('the key file', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'tripwise-sheets-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('is written once and read back; a second draw cannot replace it', () => {
    const file = path.join(dir, 'sheet-key.json');
    const key = drawSheets({ scenarios: SCENARIOS, results: RESULTS, createdAt: NOW });
    expect(readSheetKey(file)).toBeNull();
    writeSheetKey(file, key);
    expect(readSheetKey(file)).toEqual(key);
    expect(() => writeSheetKey(file, key)).toThrow(/EEXIST/);
  });

  it('refuses a file that is not a key', () => {
    const file = path.join(dir, 'other.json');
    writeFileSync(file, '{"ratings": 3}');
    expect(() => readSheetKey(file)).toThrow(/is not a sheet key/);
  });
});

describe('what the sheets show', () => {
  it('escapes text that could become a link, an image, HTML or a table cell', () => {
    expect(markdownText('Evil ![x](http://e.com/x.png) <img src=x> *bold* | a\\b\nnext‮')).toBe(
      'Evil !\\[x\\](http://e.com/x.png) \\<img src=x\\> \\*bold\\* \\| a\\\\b next',
    );
  });

  it('links a place to its OpenStreetMap page', () => {
    expect(osmUrl('N542886858')).toBe('https://www.openstreetmap.org/node/542886858');
    expect(osmUrl('W1')).toBe('https://www.openstreetmap.org/way/1');
    expect(osmUrl('R357794')).toBe('https://www.openstreetmap.org/relation/357794');
    for (const ref of ['X1', 'N', 'N12a', 'n12']) expect(osmUrl(ref)).toBeNull();
  });

  it("shows the baseline's plan as the model wrote it", () => {
    const plan: BaselinePlan = {
      cannotBeDone: false,
      summary: '',
      days: [
        {
          dayNo: 2,
          items: [
            {
              name: 'B',
              start: '10:00',
              end: '11:00',
              outdoor: false,
              travelFromPrevious: undefined,
            },
          ],
        },
        {
          dayNo: 1,
          // A first item cannot travel from anywhere, whatever the model wrote.
          items: [
            {
              name: 'A',
              start: '09:00',
              end: '10:00',
              outdoor: true,
              travelFromPrevious: 'driving',
            },
          ],
        },
      ],
    };
    expect(planFromBaseline(plan)).toEqual([
      {
        dayNo: 1,
        items: [{ name: 'A', start: '09:00', end: '10:00', outdoor: true, travel: null }],
      },
      {
        dayNo: 2,
        items: [{ name: 'B', start: '10:00', end: '11:00', outdoor: false, travel: null }],
      },
    ]);
  });

  it('shows every plan in one form, with its request and group, and nothing that names the system', () => {
    const scenarios = [scenario('s01'), scenario('s02')];
    const key = drawSheets({
      scenarios,
      results: new Map(scenarios.map((s) => [s.id, done(s.id)])),
      createdAt: NOW,
    });
    const agentPlan: SheetDay[] = [
      {
        dayNo: 1,
        items: [
          {
            start: '09:30',
            end: '11:00',
            name: 'Kinkaku-ji (Rokuon-ji)',
            outdoor: true,
            travel: null,
          },
          {
            start: '11:30',
            end: '12:30',
            name: 'Evil ![x](http://e.com/x.png) <img src=x>',
            outdoor: false,
            travel: 'driving',
          },
        ],
      },
    ];
    const baselinePlan = planFromBaseline({ cannotBeDone: false, summary: '', days: PLAN_DAYS });
    const plans = new Map(
      key.ratings.map((rated) => [rated.code, rated.system === 'agent' ? agentPlan : baselinePlan]),
    );
    const sheet = renderRatingSheet(key, scenarios, plans);

    expect(sheet).toContain('## R04');
    expect(sheet).toContain(
      '**Trip:** 2 days in Kyoto, 2 people. Daily budget per person: stay 9,000 JPY, food ' +
        '4,000 JPY, local transport not set, other not set.',
    );
    expect(sheet).toContain(
      '| A | 100,000 JPY | Normal (up to 8 hours a day) | spiritual places |',
    );
    expect(sheet).toContain(
      '| B | not given | Relaxed (up to 6 hours a day) | nature, museums and art |',
    );
    expect(sheet).toContain('**Request:** A temple morning.');
    expect(sheet).toContain('- 09:00–10:30 Kinkaku-ji; outdoors\n');
    expect(sheet).toContain('- 11:00–12:00 Ryoan-ji; walk from the previous place\n');
    expect(sheet).toContain('- 09:30–11:00 Kinkaku-ji (Rokuon-ji); outdoors\n');
    expect(sheet).toContain(
      '- 11:30–12:30 Evil !\\[x\\](http://e.com/x.png) \\<img src=x\\>; drive from the previous place',
    );
    // A day of the trip with nothing in it is shown as such.
    expect(sheet).toContain('**Day 2**\n\n- Nothing planned.');
    expect(sheet).toContain(
      '[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)',
    );
    // Blind: no system, no scenario ID, no unescaped HTML.
    expect(sheet).not.toMatch(/agent|baseline|s01|s02/i);
    expect(sheet).not.toMatch(/(?<!\\)<img/);
  });

  it('shows each place to check with the map match or a search link', () => {
    const key = drawSheets({
      scenarios: [scenario('s01')],
      results: new Map([
        [
          's01',
          done('s01', {
            baseline: baselineAttempt({ places: [found('Kinkaku-ji'), missed('Café (Old) & Co')] }),
          }),
        ],
      ]),
      createdAt: NOW,
    });
    const sheet = renderPlaceSheet(
      key,
      new Map([
        ['P01', 'https://www.openstreetmap.org/way/123'],
        ['P02', null],
      ]),
    );
    expect(sheet).toContain('## Part 1: matches (P01 to P01)');
    expect(sheet).toContain('## Part 2: names not found (P02 to P02)');
    expect(sheet).toContain(
      '- The map found: Kinkaku-ji (map), Kyoto, Japan ([on OpenStreetMap](https://www.openstreetmap.org/way/123))',
    );
    expect(sheet).toContain('- The model wrote: Café (Old) & Co');
    // Brackets are encoded, or Markdown would end the link at the first ")".
    expect(sheet).toContain(
      '[Search OpenStreetMap](https://www.openstreetmap.org/search?query=Caf%C3%A9%20%28Old%29%20%26%20Co%2C%20Kyoto)',
    );
    expect(sheet).toContain('Drawn from 1 name the map matched and 1 it did not find');
    expect(sheet).toContain(
      '[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)',
    );
  });
});

describe('reading the plans from the database', () => {
  let services: Services | undefined;
  beforeEach(resetDatabase);
  afterEach(async () => {
    await services?.agentRunner.shutdown(1_000);
    services = undefined;
  });
  afterAll(disconnect);

  it('reads a saved plan, the baseline as written and the map links, by code', async () => {
    const answer = JSON.stringify({
      cannotBeDone: false,
      summary: '',
      days: [
        {
          dayNo: 1,
          items: [
            { name: 'Kinkaku-ji', start: '09:00', end: '10:00', outdoor: true },
            {
              name: 'Kinkaku-ji',
              start: '10:30',
              end: '11:00',
              outdoor: false,
              travelFromPrevious: 'walking',
            },
            {
              name: 'No Such Temple',
              start: '11:30',
              end: '12:00',
              outdoor: false,
              travelFromPrevious: 'driving',
            },
          ],
        },
      ],
    });
    const llm: LlmClient = {
      model: 'fake-model',
      complete: () =>
        Promise.resolve({
          content: answer,
          reasoning: null,
          toolCalls: [],
          finishReason: 'stop',
          usage: { inputTokens: 100, outputTokens: 50, cachedTokens: null, reasoningTokens: null },
        }),
    };
    services = createEvalServices({
      prisma: testPrisma(),
      providers: {
        places: createRecordedPlaceProvider(),
        routing: estimateOnlyRouting,
        weather: scriptedWeather(),
      },
      llm,
      logger: createLogger({ silent: true }),
    });
    const deps = { prisma: testPrisma(), services, llm, counter: createRequestCounter() };
    const kyoto = scenario('db-one');
    const madeTrip = await createTripFor(deps, kyoto, 'baseline', 1);
    const asked = await askBaselineFor(deps, kyoto, madeTrip);
    const scored = await scoreBaselineFor(deps, madeTrip, asked);
    const [first, , last] = scored?.score.places ?? [];
    const planId = scored?.score.planId as string;
    const mapName = first?.matchedName as string;

    // The saved plan: the found items only, under the map's name, with the travel mode.
    const saved = await loadSavedPlan(testPrisma(), planId);
    expect(saved).toEqual([
      {
        dayNo: 1,
        items: [
          { start: '09:00', end: '10:00', name: mapName, outdoor: true, travel: null },
          { start: '10:30', end: '11:00', name: mapName, outdoor: false, travel: 'walking' },
        ],
      },
    ]);

    const results = new Map([
      [
        kyoto.id,
        resultsOf(
          kyoto.id,
          [{ ...base(1), record: agentRecord(2, planId) }],
          [{ ...base(1), asked, scored }],
        ),
      ],
    ]);
    const key: SheetKey = {
      createdAt: NOW.toISOString(),
      seeds: { rating: 1, places: 2 },
      eligible: { scenarios: 1, matches: 1, misses: 1 },
      ratings: [
        { code: 'R01', scenarioId: kyoto.id, system: 'agent', attempt: 1 },
        { code: 'R02', scenarioId: kyoto.id, system: 'baseline', attempt: 1 },
      ],
      places: [first, last].map((place, index) => ({
        ...(place as BaselinePlace),
        code: `P0${index + 1}`,
        kind: index === 0 ? ('match' as const) : ('miss' as const),
        scenarioId: kyoto.id,
        attempt: 1,
        destination: 'kyoto' as const,
      })),
    };
    const plans = await loadRatedPlans(testPrisma(), key, results);
    expect(plans.get('R01')).toEqual(saved);
    // The baseline as the model wrote it: all three items, its own names.
    expect(plans.get('R02')?.[0]?.items.map((item) => [item.name, item.travel])).toEqual([
      ['Kinkaku-ji', null],
      ['Kinkaku-ji', 'walking'],
      ['No Such Temple', 'driving'],
    ]);

    const links = await loadPlaceLinks(testPrisma(), key);
    expect(links.get('P01')).toMatch(
      /^https:\/\/www\.openstreetmap\.org\/(node|way|relation)\/\d+$/,
    );
    expect(links.get('P02')).toBeNull();

    // A plan that is not there is reported, not skipped.
    await expect(
      loadRatedPlans(
        testPrisma(),
        { ...key, ratings: [{ code: 'R03', scenarioId: 'gone', system: 'agent', attempt: 1 }] },
        results,
      ),
    ).rejects.toThrow(/R03: no agent plan for gone/);
  });
});
