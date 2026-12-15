import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createPlaceRefs,
  type PlaceRefs,
  UNKNOWN_PLACE_MESSAGE,
} from '../../src/agent/placeRefs.ts';
import { SYSTEM_PROMPT } from '../../src/agent/prompt.ts';
import { AGENT_TOOLS, toolRegistry } from '../../src/agent/tools/index.ts';
import type { AgentTool, ToolContext, ToolOutcome } from '../../src/agent/tools/tool.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import { estimateOnlyRouting } from '../../src/providers/routing.ts';
import type { Services } from '../../src/services/index.ts';
import { NOT_YET, rainChance, scriptedWeather } from '../helpers/fakeWeather.ts';
import {
  addMember,
  buildAppWithServices,
  createTrip,
  disconnect,
  resetDatabase,
  searchMuseums,
  signUp,
  testPrisma,
  type Client,
} from '../helpers/testApp.ts';

/*
 * The agent's tools against the test database (PLAN.md section 9). Places come from the
 * recorded Kyoto museum search; budgets and forecasts are test inputs. The trip runs from
 * 2027-04-02 to 2027-04-05 (4 days).
 */

const registry = toolRegistry();
const weather = scriptedWeather({
  '2027-04-03': rainChance('2027-04-03', 70),
  '2027-04-04': 'fail',
});

let services: Services;
let owner: Client;
let editor: Client;
let ownerUser: { id: string; email: string; displayName: string };
let tripId: string;
let runId: string;
let places: { id: string; name: string; category: string }[];
let refs: PlaceRefs;

/** Any UUID: the model must never see one for a place (D61). */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

beforeEach(async () => {
  // A new run's list: no place has a short ID until a tool shows it.
  refs = createPlaceRefs();
  await resetDatabase();
  const built = buildAppWithServices({ weatherProvider: weather });
  services = built.services;
  ({ agent: owner, user: ownerUser } = await signUp(built.app, 'Owner'));
  editor = (await signUp(built.app, 'Editor')).agent;
  tripId = await createTrip(owner, { title: 'Secret birthday trip' });
  await addMember(owner, tripId, editor, 'editor');
  places = await searchMuseums(owner, tripId);
  // A run for save_draft_plan to name as the plan's creator.
  runId = (await testPrisma().agentRun.create({ data: { tripId, trigger: 'user_request' } })).id;
});
afterAll(disconnect);

const context = (): ToolContext => ({
  tripId,
  runId,
  today: new Date('2027-03-30T08:00:00Z'),
  prisma: testPrisma(),
  placeService: services.placeService,
  planService: services.planService,
  proposalService: services.proposalService,
  routing: estimateOnlyRouting,
  weather,
  placeRefs: refs,
});

function tool(name: string): AgentTool {
  const found = registry.get(name);
  if (!found) throw new Error(`No tool ${name}`);
  return found;
}

/** Parses the arguments like the loop does, then runs the tool. */
async function run(name: string, args: unknown): Promise<ToolOutcome> {
  const parsed = tool(name).parse(args);
  if (!parsed.ok) throw new Error(`Invalid arguments: ${JSON.stringify(parsed.issues)}`);
  return tool(name).run(context(), parsed.args);
}

async function result(name: string, args: unknown) {
  const outcome = await run(name, args);
  if (!outcome.ok) throw new Error(`Tool failed: ${JSON.stringify(outcome.error)}`);
  return outcome.result as Record<string, unknown>;
}

const place = (index: number) => {
  const found = places[index];
  if (!found) throw new Error(`The recorded search has no place ${index}`);
  return found;
};

/** The place's short ID in this run, as search_places hands it out. */
const ref = (index: number) => refs.refFor(place(index));

describe('the tool list', () => {
  it('is exactly the allowlist: no tool accepts plans, changes members or budgets, or deletes', () => {
    expect(registry.names).toEqual([
      'get_trip_context',
      'search_places',
      'get_travel_time',
      'get_forecast',
      'save_draft_plan',
      'propose_options',
      'finish',
    ]);
  });

  it.each(AGENT_TOOLS.map((agentTool) => [agentTool.spec.name, agentTool] as const))(
    '%s offers the model an object schema that refuses unknown fields',
    (_name, agentTool) => {
      expect(agentTool.spec.parameters).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
      expect(agentTool.spec.parameters).not.toHaveProperty('$schema');
      expect(agentTool.spec.description.length).toBeGreaterThan(20);
    },
  );

  it('leaves out the long pattern Zod writes for dates, but still checks them', () => {
    const specs = JSON.stringify(AGENT_TOOLS.map((agentTool) => agentTool.spec));
    expect(specs).toContain('"format":"date"');
    expect(specs).not.toContain('02-29');
    // The short time pattern stays: it shows the model the format.
    expect(JSON.stringify(tool('save_draft_plan').spec.parameters)).toContain('"pattern"');
    expect(tool('get_forecast').parse({ date: '2026-02-30' })).toMatchObject({ ok: false });
  });

  it('takes places by short ID, never by UUID (D61)', () => {
    const specs = JSON.stringify(AGENT_TOOLS.map((agentTool) => agentTool.spec));
    expect(specs).not.toContain('uuid');
    expect(
      tool('get_travel_time').parse({ fromPlaceId: ' ', toPlaceId: 'y', profile: 'walking' }),
    ).toMatchObject({ ok: false });
  });

  it('gives save_draft_plan no way to send a cost (PLAN.md section 9)', () => {
    expect(JSON.stringify(tool('save_draft_plan').spec.parameters)).not.toMatch(/cost/i);
    const draft = {
      days: [
        {
          dayNo: 1,
          items: [
            {
              placeId: ref(0),
              start: '09:00',
              end: '10:00',
              outdoor: false,
              costPerPerson: '0',
            },
          ],
        },
      ],
    };
    expect(tool('save_draft_plan').parse(draft)).toMatchObject({
      ok: false,
      issues: [{ path: 'days.0.items.0' }],
    });
  });
});

describe('get_trip_context', () => {
  beforeEach(async () => {
    expect(
      (
        await owner
          .patch(`/api/trips/${tripId}/members/me`)
          .send({ budgetPerPerson: '30000', pace: 'packed', interests: ['museums_art'] })
      ).status,
    ).toBe(200);
    expect(
      (
        await editor
          .patch(`/api/trips/${tripId}/members/me`)
          .send({ budgetPerPerson: '20000', pace: 'normal', interests: ['food', 'nature'] })
      ).status,
    ).toBe(200);
    expect(
      (
        await owner
          .put(`/api/trips/${tripId}/category-budgets`)
          .send({ stay: '3000', food: '1500' })
      ).status,
    ).toBe(200);
  });

  it('describes the trip with anonymous members and the amounts worked out', async () => {
    const trip = await result('get_trip_context', {});
    expect(trip).toMatchObject({
      today: '2027-03-30',
      trip: {
        startDate: '2027-04-02',
        endDate: '2027-04-05',
        days: [
          { dayNo: 1, date: '2027-04-02' },
          { dayNo: 2, date: '2027-04-03' },
          { dayNo: 3, date: '2027-04-04' },
          { dayNo: 4, date: '2027-04-05' },
        ],
        currency: 'INR',
      },
      // In the order they joined: the owner first.
      members: [
        {
          label: 'Member A',
          budgetPerPerson: '30000.00',
          pace: 'packed',
          interests: ['museums_art'],
        },
        {
          label: 'Member B',
          budgetPerPerson: '20000.00',
          pace: 'normal',
          interests: ['food', 'nature'],
        },
      ],
      rules: {
        dailyLimitHours: 8,
        dailyLimitReason:
          'Activities plus travel per day, for everyone: the most relaxed pace in the group (normal) sets it.',
        maxDistanceKm: 60,
      },
      budget: {
        categoriesTotalPerPerson: '18000.00', // (3000 + 1500) × 4 days
        lowestMemberBudget: '20000.00',
        leftForItemCostsPerPerson: '2000.00',
      },
      currentPlan: null,
    });
  });

  it('never contains names, emails or the trip title', async () => {
    const text = JSON.stringify(await result('get_trip_context', {}));
    expect(text).not.toContain(ownerUser.email);
    expect(text).not.toContain('Owner');
    expect(text).not.toContain('Editor');
    expect(text).not.toContain('Secret birthday trip');
  });

  it('shows a negative amount left when the category budgets alone are too much', async () => {
    await owner.put(`/api/trips/${tripId}/category-budgets`).send({ stay: '6000' });
    const trip = await result('get_trip_context', {});
    expect(trip.budget).toMatchObject({
      categoriesTotalPerPerson: '24000.00',
      leftForItemCostsPerPerson: '-4000.00',
    });
  });

  it('includes the newest plan with its report, preferring the accepted one', async () => {
    const draft = {
      days: [
        {
          dayNo: 1,
          items: [{ placeId: place(0).id, start: '09:00', end: '10:00', outdoor: false }],
        },
      ],
    };
    const first = await services.planService.createDraftPlan(tripId, draft);
    expect((await owner.post(`/api/plans/${first.id}/accept`)).status).toBe(200);
    await services.planService.createDraftPlan(tripId, {
      days: [
        {
          dayNo: 9,
          items: [{ placeId: place(1).id, start: '09:00', end: '10:00', outdoor: false }],
        },
      ],
    });

    const trip = await result('get_trip_context', {});
    expect(trip.currentPlan).toMatchObject({
      planId: first.id,
      status: 'accepted',
      days: [
        {
          dayNo: 1,
          items: [{ placeId: expect.any(String), start: '09:00', travelFromPrevious: null }],
        },
      ],
      errors: [],
    });
    // The plan's place now has a short ID in this run's list, so a new save can keep it
    // (D61). Read before the test calls ref(), which would add it to the list itself.
    const shownId = (trip.currentPlan as { days: { items: { placeId: string }[] }[] }).days[0]
      ?.items[0]?.placeId;
    expect(refs.placeIdFor(shownId ?? '')).toBe(place(0).id);
    expect(JSON.stringify(trip.currentPlan)).not.toContain(place(0).id);
  });
});

describe('get_trip_context: votes (D77)', () => {
  it('shows the newest votes with counts and results, never who voted', async () => {
    const ask = (question: string) =>
      services.proposalService.createProposal(
        tripId,
        { question, options: [{ label: 'Gardens' }, { label: 'Museums' }] },
        { createdByRunId: runId },
      );
    await ask('Oldest question?');
    const tied = await ask('Second question?');
    const decided = await ask('Third question?');
    const open = await ask('Newest question?');
    const vote = (proposal: typeof open, client: Client, index: number) =>
      client
        .post(`/api/proposals/${proposal.id}/vote`)
        .send({ optionId: proposal.options[index]?.id });
    expect((await vote(decided, owner, 1)).status).toBe(200);
    expect((await vote(decided, editor, 1)).status).toBe(200);
    expect((await vote(tied, owner, 0)).status).toBe(200);
    expect((await vote(tied, editor, 1)).status).toBe(200);
    expect((await vote(open, editor, 0)).status).toBe(200);
    for (const proposal of [tied, decided]) {
      expect((await owner.post(`/api/proposals/${proposal.id}/close`)).status).toBe(200);
    }

    const trip = await result('get_trip_context', {});

    expect(trip.votes).toEqual([
      {
        question: 'Newest question?',
        options: [
          { label: 'Gardens', planVersion: null, votes: 1 },
          { label: 'Museums', planVersion: null, votes: 0 },
        ],
        votesCast: 1,
        members: 2,
        result: 'Still open: these are the votes so far.',
      },
      expect.objectContaining({
        question: 'Third question?',
        result: 'Closed. The group chose: Museums.',
      }),
      expect.objectContaining({
        question: 'Second question?',
        result: 'Closed as a tie between: Gardens; Museums.',
      }),
    ]);
    const shown = JSON.stringify(trip.votes);
    expect(shown).not.toContain(ownerUser.id);
    expect(shown).not.toContain('Owner');
    expect(shown).not.toContain('Oldest question?');
  });
});

describe('search_places', () => {
  it('returns at most 8 places with their IDs and distance from the centre, and no addresses', async () => {
    const found = (await result('search_places', { category: 'museum' })).places as Record<
      string,
      unknown
    >[];
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThanOrEqual(8);
    for (const entry of found) {
      expect(Object.keys(entry).sort()).toEqual(
        expect.arrayContaining(['category', 'distanceKm', 'name', 'placeId']),
      );
      expect(entry).not.toHaveProperty('address');
    }
    // Each short ID leads back to the stored place, in the search's order.
    expect(found.map((entry) => refs.placeIdFor(String(entry.placeId)))).toEqual(
      places.map((entry) => entry.id),
    );
  });

  it('names places by short IDs made from their names, never by UUID (D61)', async () => {
    const found = (await result('search_places', { category: 'museum' })).places as {
      name: string;
      placeId: string;
    }[];
    expect(JSON.stringify(found)).not.toMatch(UUID);
    const idOf = (name: string) => found.find((entry) => entry.name === name)?.placeId;
    expect(idOf('The Tale of Genji Museum')).toBe('the-tale-of-genji-museum');
    expect(idOf('SUE SARASA MUSEUM of ART')).toBe('sue-sarasa-museum-of-art');
    // No Latin letters in the name: the kind of place stands in.
    expect(idOf('泉屋博古館')).toBe('museum');
    // A second search hands out the same IDs again.
    const again = (await result('search_places', { category: 'museum' })).places as {
      placeId: string;
    }[];
    expect(again.map((entry) => entry.placeId)).toEqual(found.map((entry) => entry.placeId));
  });

  it.each([
    ['neither', {}],
    ['both', { category: 'museum', name: 'Kyoto National Museum' }],
    ['an unknown category', { category: 'casino' }],
    ['control characters', { name: 'Kinkaku\u0000ji' }],
    ['an unknown field', { query: 'museum' }],
  ])('refuses %s', (_case, args) => {
    expect(tool('search_places').parse(args).ok).toBe(false);
  });
});

describe('get_travel_time', () => {
  it('answers in minutes (rounded up) and kilometres, and says when it is an estimate', async () => {
    const leg = await result('get_travel_time', {
      fromPlaceId: ref(0),
      toPlaceId: ref(1),
      profile: 'walking',
    });
    expect(leg).toMatchObject({
      fromPlaceId: ref(0),
      toPlaceId: ref(1),
      profile: 'walking',
      estimated: true,
    });
    expect(Number.isInteger(leg.durationMin)).toBe(true);
    expect(leg.note).toMatch(/estimate/);
  });

  it('refuses IDs this run never handed out, a stored place’s UUID included', async () => {
    expect(
      await run('get_travel_time', {
        fromPlaceId: ref(0),
        toPlaceId: 'nowhere-museum',
        profile: 'driving',
      }),
    ).toEqual({
      ok: false,
      error: {
        code: 'unknown_place',
        message: UNKNOWN_PLACE_MESSAGE,
        details: { placeIds: ['nowhere-museum'] },
      },
    });
    expect(
      await run('get_travel_time', {
        fromPlaceId: place(0).id,
        toPlaceId: place(1).id,
        profile: 'driving',
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'unknown_place', details: { placeIds: [place(0).id, place(1).id] } },
    });
  });
});

describe('get_forecast', () => {
  it('returns the day’s forecast', async () => {
    expect(await result('get_forecast', { date: '2027-04-03' })).toEqual({
      date: '2027-04-03',
      status: 'available',
      rainChancePct: 70,
      precipitationMm: 0,
      maxTemperatureC: 20,
    });
  });

  it('says "not available yet" beyond the horizon, never a guess', async () => {
    expect(await result('get_forecast', { date: '2027-04-02' })).toEqual({
      date: '2027-04-02',
      status: 'not_available_yet',
      lastForecastDate: NOT_YET.status === 'not_available_yet' ? NOT_YET.lastForecastDate : '',
    });
  });

  it('only looks up the trip’s own dates', async () => {
    expect(await run('get_forecast', { date: '2027-04-06' })).toMatchObject({
      ok: false,
      error: { code: 'date_outside_trip' },
    });
  });

  it('lets a weather failure through for the loop to report', async () => {
    await expect(run('get_forecast', { date: '2027-04-04' })).rejects.toBeInstanceOf(ProviderError);
  });
});

describe('save_draft_plan', () => {
  it('saves a version made by this run and returns the report', async () => {
    const saved = await result('save_draft_plan', {
      days: [
        {
          dayNo: 1,
          items: [
            { placeId: ref(0), start: '09:00', end: '10:00', outdoor: false },
            // One minute later: never enough time to travel between two museums.
            {
              placeId: ref(1),
              start: '10:01',
              end: '11:00',
              outdoor: false,
              travelFromPrevious: 'walking',
            },
          ],
        },
      ],
    });

    expect(saved).toMatchObject({
      versionNo: 1,
      verdict: '1 error: change the plan and save it again.',
      errors: [{ rule: 'not_enough_travel_time' }],
      totals: { currency: 'INR', isLowerBound: true },
    });
    const stored = await testPrisma().plan.findUniqueOrThrow({
      where: { id: String(saved.planId) },
    });
    expect(stored.createdByRunId).toBe(runId);
    // The plan stores the places' real IDs, not the short ones (D61).
    const items = await testPrisma().planItem.findMany({
      where: { planId: stored.id },
      orderBy: { position: 'asc' },
    });
    expect(items.map((item) => item.placeId)).toEqual([place(0).id, place(1).id]);

    // Every leg, with the smallest gap that passes, so fixes need no lookups (D57).
    const leg = await testPrisma().planLeg.findFirstOrThrow({ where: { planId: stored.id } });
    const travelMin = Math.ceil(leg.durationS / 60);
    expect(saved.travel).toEqual([
      {
        dayNo: 1,
        toItem: 2,
        mode: 'walking',
        travelMin,
        minGapMin: travelMin + 10,
        estimated: leg.estimated,
      },
    ]);
  });

  it('lists the legs of every day, none before the first item of a day', async () => {
    const item = (index: number, start: string, end: string, travel?: 'walking' | 'driving') => ({
      placeId: ref(index),
      start,
      end,
      outdoor: false,
      ...(travel ? { travelFromPrevious: travel } : {}),
    });
    const saved = await result('save_draft_plan', {
      days: [
        { dayNo: 1, items: [item(0, '09:00', '10:00'), item(1, '13:00', '14:00', 'driving')] },
        { dayNo: 2, items: [item(2, '10:00', '11:00')] },
        { dayNo: 3, items: [item(3, '09:00', '10:00'), item(4, '15:00', '16:00', 'walking')] },
      ],
    });
    expect(
      (saved.travel as { dayNo: number; toItem: number; mode: string }[]).map((leg) => [
        leg.dayNo,
        leg.toItem,
        leg.mode,
      ]),
    ).toEqual([
      [1, 2, 'driving'],
      [3, 2, 'walking'],
    ]);
  });

  it('refuses IDs this run never handed out, a stored place’s UUID included, and saves nothing', async () => {
    const item = (placeId: string, start: string, travel?: 'walking') => ({
      placeId,
      start,
      end: `${start.slice(0, 2)}:50`,
      outdoor: false,
      ...(travel ? { travelFromPrevious: travel } : {}),
    });
    const draft = {
      days: [
        {
          dayNo: 1,
          items: [
            item(ref(0), '09:00'),
            item('nowhere-museum', '11:00', 'walking'),
            item(place(1).id, '13:00', 'walking'),
            item('nowhere-museum', '15:00', 'walking'),
          ],
        },
      ],
    };
    expect(await run('save_draft_plan', draft)).toEqual({
      ok: false,
      error: {
        code: 'unknown_place',
        message: UNKNOWN_PLACE_MESSAGE,
        // Each unknown ID once, in the order the plan uses them.
        details: { placeIds: ['nowhere-museum', place(1).id] },
      },
    });
    expect(await testPrisma().plan.count({ where: { tripId } })).toBe(0);
  });
});

describe('propose_options', () => {
  /** A plan with one item on day 1: no errors. */
  const validDraft = (index: number) => ({
    days: [
      {
        dayNo: 1,
        items: [{ placeId: place(index).id, start: '09:00', end: '10:00', outdoor: false }],
      },
    ],
  });
  /** Day 9 is outside the 4-day trip: an error. */
  const invalidDraft = () => ({
    days: [
      {
        dayNo: 9,
        items: [{ placeId: place(2).id, start: '09:00', end: '10:00', outdoor: false }],
      },
    ],
  });
  const statusOf = async (versionNo: number) =>
    (
      await testPrisma().plan.findUniqueOrThrow({
        where: { tripId_versionNo: { tripId, versionNo } },
      })
    ).status;

  it('asks the group, numbers the options, and tells open pages', async () => {
    const seen: unknown[] = [];
    const unsubscribe = services.events.subscribe(tripId, (event) => seen.push(event));

    const answer = await result('propose_options', {
      question: 'Which first: temples or markets?',
      options: [
        { label: 'Temples first' },
        { label: 'Markets first', details: 'Markets are busiest in the morning.' },
      ],
    });
    unsubscribe();

    expect(answer.options).toEqual([
      { position: 1, label: 'Temples first', planVersion: null },
      { position: 2, label: 'Markets first', planVersion: null },
    ]);
    const stored = await testPrisma().proposal.findFirstOrThrow({
      include: { options: { orderBy: { position: 'asc' } } },
    });
    expect(stored).toMatchObject({ tripId, createdByRunId: runId, status: 'open' });
    expect(stored.options[1]?.details).toEqual({ text: 'Markets are busiest in the morning.' });
    expect(seen).toEqual([{ type: 'proposal.created', data: { proposalId: answer.proposalId } }]);
  });

  it('offers saved plans without errors, marking a draft as proposed but not an accepted plan', async () => {
    const first = await services.planService.createDraftPlan(tripId, validDraft(0));
    expect((await owner.post(`/api/plans/${first.id}/accept`)).status).toBe(200);
    await services.planService.createDraftPlan(tripId, validDraft(1));

    const answer = await result('propose_options', {
      question: 'Keep the accepted plan or switch to version 2?',
      options: [
        { label: 'Keep version 1', planVersion: 1 },
        { label: 'Switch to version 2', planVersion: 2 },
      ],
    });

    expect(answer.options).toMatchObject([{ planVersion: 1 }, { planVersion: 2 }]);
    expect(await statusOf(1)).toBe('accepted');
    expect(await statusOf(2)).toBe('proposed');
  });

  it('refuses a plan with errors, a replaced plan or a missing version, and saves nothing', async () => {
    const first = await services.planService.createDraftPlan(tripId, validDraft(0));
    const second = await services.planService.createDraftPlan(tripId, validDraft(1));
    expect((await owner.post(`/api/plans/${first.id}/accept`)).status).toBe(200);
    expect((await owner.post(`/api/plans/${second.id}/accept`)).status).toBe(200);
    await services.planService.createDraftPlan(tripId, invalidDraft());
    await services.planService.createDraftPlan(tripId, validDraft(3));

    for (const [planVersion, code] of [
      [1, 'plan_not_proposable'],
      [3, 'plan_has_errors'],
      [7, 'plan_version_not_found'],
    ] as const) {
      const outcome = await run('propose_options', {
        question: 'Which version?',
        options: [
          { label: 'Version 4', planVersion: 4 },
          { label: 'The other one', planVersion },
        ],
      });
      expect(outcome).toMatchObject({ ok: false, error: { code } });
    }
    expect(await testPrisma().proposal.count()).toBe(0);
    // Refused as a whole: version 4 was not marked proposed by a failed attempt.
    expect(await statusOf(4)).toBe('draft');
  });

  it('needs 2 to 4 options with different labels', async () => {
    const options = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ label: `Option ${index + 1}` }));
    expect(tool('propose_options').parse({ question: 'Q?', options: options(1) })).toMatchObject({
      ok: false,
    });
    expect(tool('propose_options').parse({ question: 'Q?', options: options(5) })).toMatchObject({
      ok: false,
    });
    expect(
      await run('propose_options', {
        question: 'Which day?',
        options: [{ label: 'Day 1' }, { label: 'day 1 ' }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'proposal_invalid' } });
    expect(await testPrisma().proposal.count()).toBe(0);
  });
});

describe('finish', () => {
  it('ends the run with the summary', async () => {
    expect(
      await run('finish', { summary: 'Day 1: museums.\nDay 2: free.', cannotBeDone: false }),
    ).toEqual({
      ok: true,
      result: { ended: true },
      finishSummary: 'Day 1: museums.\nDay 2: free.',
    });
  });

  it.each([
    ['an empty summary', '  '],
    ['control characters', 'a\u0007b'],
    ['a long one', 'x'.repeat(1501)],
  ])('refuses %s', (_case, summary) => {
    expect(tool('finish').parse({ summary, cannotBeDone: false }).ok).toBe(false);
  });

  // The evaluation counts impossible requests from this field, so it may not be left out (D81).
  it('needs cannotBeDone, as true or false', () => {
    const missing = tool('finish').parse({ summary: 'Done.' });
    expect(missing).toMatchObject({ ok: false, issues: [{ path: 'cannotBeDone' }] });
    expect(tool('finish').parse({ summary: 'Done.', cannotBeDone: 'no' }).ok).toBe(false);
    expect(tool('finish').parse({ summary: 'Over budget.', cannotBeDone: true })).toEqual({
      ok: true,
      args: { summary: 'Over budget.', cannotBeDone: true },
    });
  });

  it('tells the model when to set it', () => {
    const { spec } = tool('finish');
    expect(spec.description).toContain(
      'Set cannotBeDone to true only when the request cannot be met',
    );
    expect(spec.parameters).toMatchObject({
      properties: { cannotBeDone: { type: 'boolean' } },
      required: expect.arrayContaining(['summary', 'cannotBeDone']) as unknown,
    });
    expect(SYSTEM_PROMPT).toContain('call finish with cannotBeDone true');
  });
});
