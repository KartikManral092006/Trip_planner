import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  askBaseline,
  BASELINE_SYSTEM_PROMPT,
  type BaselineAnswer,
  type BaselineDeps,
  scoreBaseline,
} from '../../../eval/baseline.ts';
import { DESTINATIONS, type Scenario } from '../../../eval/scenarios.ts';
import { createScenarioTrip, withPinnedDestinations } from '../../../eval/setupScenario.ts';
import { LlmError } from '../../src/agent/llm.ts';
import { PLAN_RULES } from '../../src/agent/prompt.ts';
import { type DraftPlan, draftPlanSchema } from '../../src/planning/draftPlan.ts';
import type { PlaceProvider, PlaceResult } from '../../src/providers/places.ts';
import { scriptedLlm, type ScriptStep } from '../agent/mockLlm.ts';
import { createRecordedPlaceProvider } from '../helpers/recordedPlaces.ts';
import { buildAppWithServices, disconnect, resetDatabase, testPrisma } from '../helpers/testApp.ts';

/* The evaluation's baseline (PLAN.md section 12, D82), with a scripted model. */

const NOW = new Date('2027-01-10T08:00:00.000Z');

const SCENARIO: Scenario = {
  id: 'kyoto-two',
  destination: 'kyoto',
  startsInDays: 5,
  lengthDays: 2,
  currency: 'JPY',
  members: [
    { budgetPerPerson: '60000', pace: 'normal', interests: ['spiritual'] },
    { budgetPerPerson: '45000', pace: 'relaxed', interests: ['nature'] },
  ],
  categoryBudgets: { stay: '9000', food: '4000', local_transport: null, other: null },
  request: 'Two days of temples and gardens.',
  impossible: false,
};

/** Map answers for a few Kyoto names; any other name finds nothing. */
const KNOWN: Record<string, { lat: number; lon: number }> = {
  'kinkaku-ji': { lat: 35.0394, lon: 135.7292 },
  'ginkaku-ji': { lat: 35.027, lon: 135.7982 },
  'fushimi inari taisha': { lat: 34.9671, lon: 135.7727 },
};

function kyotoPlaces(): PlaceProvider & { searched: string[] } {
  const searched: string[] = [];
  return {
    searched,
    geocode: () => Promise.reject(new Error('not used')),
    search(search) {
      const name = (search.name ?? '').toLowerCase();
      searched.push(name);
      const point = KNOWN[name];
      if (point === undefined) return Promise.resolve([]);
      const result: PlaceResult = {
        provider: 'nominatim',
        providerRef: `N${Object.keys(KNOWN).indexOf(name) + 1}`,
        name: name.replace(/(^|[ -])\w/g, (c) => c.toUpperCase()),
        localName: null,
        category: 'amenity:place_of_worship',
        ...point,
        address: `${name}, Kyoto`,
        raw: {},
        fetchedAt: NOW,
      };
      return Promise.resolve([result]);
    },
  };
}

async function setup(script: ScriptStep[], provider: PlaceProvider = kyotoPlaces()) {
  const { services } = buildAppWithServices({ placeProvider: withPinnedDestinations(provider) });
  const trip = await createScenarioTrip(services, SCENARIO, { today: '2027-01-10', label: 'b1' });
  const llm = scriptedLlm(...script);
  const lookups: string[] = [];
  const sleeps: number[] = [];
  const drafts: DraftPlan[] = [];
  const deps: BaselineDeps = {
    prisma: testPrisma(),
    llm,
    placeService: {
      searchPlaces: (tripId, input) => {
        lookups.push(input.q ?? '');
        return services.placeService.searchPlaces(tripId, input);
      },
    },
    planService: {
      getPlan: services.planService.getPlan,
      createDraftPlan: (tripId, draft, options) => {
        drafts.push(draft);
        return services.planService.createDraftPlan(tripId, draft, options);
      },
    },
    proposalService: services.proposalService,
    now: () => NOW,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  };
  const ask = () =>
    askBaseline(deps, {
      tripId: trip.tripId,
      requesterId: trip.ownerId,
      request: SCENARIO.request,
    });
  return { deps, trip, llm, lookups, drafts, sleeps, ask, services };
}

/** The usable plan of an answer; a test that expects one fails here if there is none. */
function planOf(answer: BaselineAnswer) {
  if (answer.plan === null) throw new Error(`expected a plan: ${answer.problems.join('; ')}`);
  return answer.plan;
}

const reply = (answer: unknown) => ({ content: JSON.stringify(answer) });
const item = (name: string, start: string, end: string, more: object = {}) => ({
  name,
  start,
  end,
  outdoor: false,
  ...more,
});

beforeEach(resetDatabase);
afterAll(disconnect);

describe('asking the baseline', () => {
  it('sends the agent’s context, request and plan rules, with no tools and no names', async () => {
    const { ask, llm } = await setup([
      reply({ cannotBeDone: true, summary: 'Over budget.', days: [] }),
    ]);
    await ask();

    const request = llm.requests[0];
    expect(request).toMatchObject({ tools: [], maxOutputTokens: 4096 });
    expect(request?.messages).toHaveLength(2);
    expect(request?.messages[0]).toEqual({ role: 'system', content: BASELINE_SYSTEM_PROMPT });
    expect(BASELINE_SYSTEM_PROMPT).toContain(PLAN_RULES);
    const user = request?.messages[1];
    expect(user?.role).toBe('user');
    const text = user?.role === 'user' ? user.content : '';
    expect(text).toContain('Request from Member A:');
    expect(text).toContain('Two days of temples and gardens.');
    expect(text).toContain(DESTINATIONS.kyoto.name);
    // Only what planning needs: no titles, account names or emails (PLAN.md section 15).
    expect(text).not.toMatch(/Evaluation|example\.invalid/);
  });

  it('reads an answer wrapped in a code fence, and keeps the text and token counts', async () => {
    const answer = {
      cannotBeDone: false,
      summary: 'Golden temple first.',
      days: [{ dayNo: 1, items: [item('Kinkaku-ji', '09:00', '10:30', { outdoor: true })] }],
      extra: 'ignored',
    };
    const { ask } = await setup([
      {
        content: `Here is the plan:\n\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``,
        usage: { outputTokens: 900 },
      },
    ]);
    const result = await ask();

    expect(result).toMatchObject({
      status: 'answered',
      model: 'scripted-test-model',
      finishReason: 'stop',
      usage: { inputTokens: 100, outputTokens: 900 },
      plan: { cannotBeDone: false, summary: 'Golden temple first.' },
    });
    expect(result.plan?.days[0]?.items[0]).toEqual({
      name: 'Kinkaku-ji',
      start: '09:00',
      end: '10:30',
      outdoor: true,
    });
    expect(result.text).toContain('Here is the plan:');
  });

  it.each([
    ['no JSON at all', { content: 'I would visit the temples.' }, 'The reply has no JSON object.'],
    [
      'broken JSON',
      { content: '{"cannotBeDone": false, "days": [' },
      'The reply has no JSON object.',
    ],
    ['JSON that does not parse', { content: '{"cannotBeDone": false,}' }, 'not valid JSON'],
    ['no cannotBeDone', reply({ days: [] }), 'cannotBeDone'],
    [
      'a time written "9:00"',
      reply({
        cannotBeDone: false,
        days: [{ dayNo: 1, items: [item('Kinkaku-ji', '9:00', '10:30')] }],
      }),
      'days.0.items.0.start',
    ],
    [
      'a second item with no travel mode',
      reply({
        cannotBeDone: false,
        days: [
          {
            dayNo: 1,
            items: [item('Kinkaku-ji', '09:00', '10:00'), item('Ginkaku-ji', '11:00', '12:00')],
          },
        ],
      }),
      'days.0.items.1.travelFromPrevious',
    ],
    [
      'a day listed twice',
      reply({
        cannotBeDone: false,
        days: [
          { dayNo: 1, items: [item('Kinkaku-ji', '09:00', '10:00')] },
          { dayNo: 1, items: [item('Ginkaku-ji', '09:00', '10:00')] },
        ],
      }),
      'Day listed twice.',
    ],
    ['a plan with no items', reply({ cannotBeDone: false, days: [] }), 'The plan has no items.'],
  ])('cannot use %s, and says why', async (_case, step, problem) => {
    const { ask } = await setup([step]);
    const result = await ask();
    expect(result).toMatchObject({ status: 'unusable_answer', plan: null });
    expect(result.problems.join(' ')).toContain(problem);
  });

  it('marks a reply cut off by the output limit, and a model that failed', async () => {
    const cut = await setup([
      { content: '{"cannotBeDone": false, "days": [', finishReason: 'length' },
    ]);
    expect(await cut.ask()).toMatchObject({ status: 'cut_off', plan: null });

    await resetDatabase();
    const failed = await setup([new LlmError('auth', 'The key was refused.')]);
    expect(await failed.ask()).toMatchObject({
      status: 'model_failed',
      problems: ['auth: The key was refused.'],
      errorKind: 'auth',
      usage: null,
    });
  });

  it('waits out a short rate limit and asks again, as the agent’s loop does', async () => {
    const { ask, sleeps, llm } = await setup([
      new LlmError('rate_limited', 'Slow down.', { retryAfterMs: 5_000 }),
      // No wait given: the loop's default, 10 s.
      new LlmError('rate_limited', 'Slow down.'),
      reply({ cannotBeDone: true, summary: 'Over budget.', days: [] }),
    ]);
    const answer = await ask();
    expect(answer).toMatchObject({ status: 'answered', errorKind: null, waitedMs: 15_000 });
    expect(sleeps).toEqual([5_000, 10_000]);
    expect(llm.requests).toHaveLength(3);
  });

  it('gives up on a long rate limit (the day’s quota) and says which kind of error', async () => {
    const { ask, sleeps } = await setup([
      new LlmError('rate_limited', 'Daily limit.', { retryAfterMs: 1_052_000 }),
    ]);
    expect(await ask()).toMatchObject({
      status: 'model_failed',
      errorKind: 'rate_limited',
      waitedMs: 0,
    });
    expect(sleeps).toEqual([]);
  });

  it('stops waiting when the waits would pass the agent’s time limit', async () => {
    // 65 s each, the longest the loop waits: 9 waits are 585 s; a 10th would pass 600 s.
    const limit = () => new LlmError('rate_limited', 'Slow down.', { retryAfterMs: 65_000 });
    const { ask, sleeps } = await setup(Array.from({ length: 10 }, limit));
    expect(await ask()).toMatchObject({ status: 'model_failed', errorKind: 'rate_limited' });
    expect(sleeps).toHaveLength(9);
  });
});

describe('scoring the baseline', () => {
  it('saves the places found, checks them, and counts the rest as not found', async () => {
    const answer = {
      cannotBeDone: false,
      summary: '',
      days: [
        {
          dayNo: 1,
          items: [
            item('Kinkaku-ji', '09:00', '10:30', { outdoor: true }),
            item('Imaginary Tea House', '11:00', '12:00', { travelFromPrevious: 'walking' }),
            item('Ginkaku-ji', '13:30', '15:00', { travelFromPrevious: 'driving' }),
          ],
        },
      ],
    };
    const { ask, deps, trip, services } = await setup([reply(answer)]);
    const asked = await ask();

    const score = await scoreBaseline(deps, trip.tripId, planOf(asked));

    expect(score.status).toBe('plan_saved');
    expect(score.places.map((p) => [p.position, p.name, p.found, p.matchedName])).toEqual([
      [1, 'Kinkaku-ji', true, 'Kinkaku-Ji'],
      [2, 'Imaginary Tea House', false, null],
      [3, 'Ginkaku-ji', true, 'Ginkaku-Ji'],
    ]);
    expect(score.report?.errors).toEqual([]);
    const saved = await services.planService.getPlan(score.planId ?? '');
    expect(saved.days[0]?.items.map((i) => [i.place.name, i.start, i.outdoor])).toEqual([
      ['Kinkaku-Ji', '09:00', true],
      ['Ginkaku-Ji', '13:30', false],
    ]);
    expect(saved.days[0]?.items[1]?.travelFromPrevious?.profile).toBe('driving');
  });

  it('lets the validator judge what it can: a day outside the trip is an error', async () => {
    const answer = {
      cannotBeDone: false,
      summary: '',
      days: [{ dayNo: 3, items: [item('Fushimi Inari Taisha', '09:00', '11:00')] }],
    };
    const { ask, deps, trip } = await setup([reply(answer)]);
    const asked = await ask();
    const score = await scoreBaseline(deps, trip.tripId, planOf(asked));
    expect(score.status).toBe('plan_saved');
    expect(score.report?.errors.map((e) => e.rule)).toContain('day_outside_trip');
  });

  it('starts a day from the first place found, which then has no travel mode', async () => {
    const answer = {
      cannotBeDone: false,
      summary: '',
      days: [
        {
          dayNo: 1,
          items: [
            item('Imaginary Tea House', '09:00', '10:00'),
            item('Ginkaku-ji', '11:00', '12:00', { travelFromPrevious: 'walking' }),
          ],
        },
      ],
    };
    const { ask, deps, trip, services, drafts } = await setup([reply(answer)]);
    const score = await scoreBaseline(deps, trip.tripId, planOf(await ask()));
    const saved = await services.planService.getPlan(score.planId ?? '');
    expect(saved.days[0]?.items).toHaveLength(1);
    expect(saved.days[0]?.items[0]?.travelFromPrevious).toBeNull();
    // The draft is one the app's own schema accepts, as the agent's save_draft_plan sends.
    expect(drafts).toHaveLength(1);
    expect(draftPlanSchema.safeParse(drafts[0]).success).toBe(true);
  });

  it('looks each name up once, and saves nothing when no place is found', async () => {
    const answer = {
      cannotBeDone: false,
      summary: '',
      days: [
        { dayNo: 1, items: [item('Imaginary Tea House', '09:00', '10:00')] },
        { dayNo: 2, items: [item('imaginary tea house ', '09:00', '10:00')] },
      ],
    };
    const { ask, deps, trip, lookups } = await setup([reply(answer)]);
    const score = await scoreBaseline(deps, trip.tripId, planOf(await ask()));

    expect(score).toMatchObject({ status: 'no_place_found', planId: null, report: null });
    expect(score.places.filter((p) => !p.found)).toHaveLength(2);
    expect(lookups).toEqual(['Imaginary Tea House']);
    expect(await testPrisma().plan.count()).toBe(0);
  });

  it('has no plan to score when the model says the request cannot be done', async () => {
    const { ask, deps, trip } = await setup([
      reply({
        cannotBeDone: true,
        summary: 'The daily spending is over the lowest budget.',
        days: [],
      }),
    ]);
    const asked = await ask();
    expect(asked).toMatchObject({ status: 'answered', plan: { cannotBeDone: true } });
    const score = await scoreBaseline(deps, trip.tripId, planOf(asked));
    expect(score).toMatchObject({
      status: 'no_plan',
      cannotBeDone: true,
      places: [],
      planId: null,
    });
  });

  it('uses the recorded map answer through the app’s own place search', async () => {
    const answer = {
      cannotBeDone: false,
      summary: '',
      days: [{ dayNo: 1, items: [item('Kinkaku-ji', '09:00', '10:30')] }],
    };
    const { ask, deps, trip } = await setup([reply(answer)], createRecordedPlaceProvider());
    const score = await scoreBaseline(deps, trip.tripId, planOf(await ask()));
    expect(score.status).toBe('plan_saved');
    expect(score.places[0]).toMatchObject({ found: true });
    expect(score.places[0]?.matchedName).toMatch(/Kinkaku/);
  });

  it('throws when the map service fails, so the runner can score again later', async () => {
    const failing: PlaceProvider = {
      geocode: () => Promise.reject(new Error('not used')),
      search: () => Promise.reject(new Error('Nominatim answered 503')),
    };
    const answer = {
      cannotBeDone: false,
      summary: '',
      days: [{ dayNo: 1, items: [item('Kinkaku-ji', '09:00', '10:30')] }],
    };
    const { ask, deps, trip } = await setup([reply(answer)], failing);
    const plan = planOf(await ask());
    await expect(scoreBaseline(deps, trip.tripId, plan)).rejects.toThrow('503');
    expect(await testPrisma().plan.count()).toBe(0);
  });
});
