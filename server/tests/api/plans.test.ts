import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  describeReport,
  listTripPlaces,
  printable,
  readDraftFile,
} from '../../scripts/plans/planTool.ts';
import type { DraftPlan } from '../../src/planning/draftPlan.ts';
import type { RoutingProvider } from '../../src/providers/routing.ts';
import { estimateLeg } from '../../src/providers/routing.ts';
import type { PlanView } from '../../src/services/planService.ts';
import { rainChance, scriptedWeather } from '../helpers/fakeWeather.ts';
import {
  addMember,
  buildApp,
  createTrip,
  disconnect,
  resetDatabase,
  searchMuseums,
  signUp,
  testPlanService,
  testPrisma,
  type Client,
} from '../helpers/testApp.ts';

/*
 * Plans through the API (PLAN.md sections 8 and 11). Drafts are created through the plan
 * service, as the development script does; everything else goes through HTTP. Places are
 * real ones from the recorded Kyoto museum search. Budgets and forecasts are test inputs.
 */

let app: ReturnType<typeof buildApp>;
let owner: Client;
let editor: Client;
let tripId: string;
let places: { id: string; name: string; lat: number; lon: number }[];

beforeEach(async () => {
  await resetDatabase();
  app = buildApp();
  owner = (await signUp(app, 'Owner')).agent;
  editor = (await signUp(app, 'Editor')).agent;
  tripId = await createTrip(owner); // Kyoto, 2027-04-02 to 2027-04-05 (4 days)
  await addMember(owner, tripId, editor, 'editor');
  places = await searchMuseums(owner, tripId);
});
afterAll(disconnect);

const place = (index: number) => {
  const found = places[index];
  if (!found) throw new Error(`The recorded search has no place ${index}`);
  return found;
};

/** Two museums on day 1 with plenty of time between them, one on day 2. */
const goodDraft = (): DraftPlan => ({
  days: [
    {
      dayNo: 1,
      items: [
        { placeId: place(0).id, start: '09:00', end: '10:30', outdoor: false },
        {
          placeId: place(1).id,
          start: '12:00',
          end: '13:30',
          outdoor: false,
          travelFromPrevious: 'driving',
          notes: 'Lunch near here',
        },
      ],
    },
    { dayNo: 2, items: [{ placeId: place(2).id, start: '10:00', end: '12:00', outdoor: true }] },
  ],
});

const rules = (issues: { rule: string }[]) => issues.map((issue) => issue.rule).sort();

async function setBudget(agent: Client, budgetPerPerson: string | null) {
  const res = await agent.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson });
  expect(res.status).toBe(200);
}

describe('a hand-made plan round-trips through the API', () => {
  it('is listed, read back in full, and carries a correct report', async () => {
    const created = await testPlanService().createDraftPlan(tripId, goodDraft());

    const list = await editor.get(`/api/trips/${tripId}/plans`);
    expect(list.status).toBe(200);
    expect(list.body.plans).toEqual([
      expect.objectContaining({ id: created.id, versionNo: 1, status: 'draft', errorCount: 0 }),
    ]);

    const res = await editor.get(`/api/plans/${created.id}`);
    expect(res.status).toBe(200);
    const plan = res.body.plan as PlanView;
    expect(plan).toMatchObject({ tripId, versionNo: 1, status: 'draft' });
    expect(plan.days.map((day) => [day.dayNo, day.date])).toEqual([
      [1, '2027-04-02'],
      [2, '2027-04-03'],
    ]);

    const [first, second] = plan.days[0]?.items ?? [];
    expect(first).toMatchObject({
      position: 1,
      place: { id: place(0).id, name: place(0).name },
      start: '09:00',
      end: '10:30',
      costPerPerson: null,
      costSource: null,
      travelFromPrevious: null,
    });
    // The test app has no routing service, so the leg is the marked straight-line estimate.
    expect(second?.travelFromPrevious).toEqual({
      profile: 'driving',
      ...estimateLeg(place(0), place(1), 'driving'),
    });
    expect(second?.notes).toBe('Lunch near here');

    expect(plan.validation.errors).toEqual([]);
    expect(rules(plan.validation.warnings)).toEqual([
      'estimated_travel_time',
      'forecast_not_available', // the outdoor item on day 2; the forecast does not reach April
      'missing_member_budget',
      'unknown_cost',
    ]);
    expect(plan.validation.totals).toMatchObject({
      currency: 'INR',
      tripDays: 4,
      totalPerPerson: '0.00',
      isLowerBound: true,
      withinBudget: null,
    });
  });

  it('numbers each new draft as the next version', async () => {
    const service = testPlanService();
    await service.createDraftPlan(tripId, goodDraft());
    await Promise.all([
      service.createDraftPlan(tripId, goodDraft()),
      service.createDraftPlan(tripId, goodDraft()),
    ]);

    const res = await owner.get(`/api/trips/${tripId}/plans`);
    expect(res.body.plans.map((plan: { versionNo: number }) => plan.versionNo)).toEqual([3, 2, 1]);
  });

  it('saves a plan with mistakes, with a report saying what is wrong', async () => {
    const draft: DraftPlan = {
      days: [
        {
          dayNo: 1,
          items: [
            { placeId: place(0).id, start: '09:00', end: '11:00', outdoor: false },
            {
              placeId: place(0).id,
              start: '10:00',
              end: '12:00',
              outdoor: false,
              travelFromPrevious: 'walking',
            },
          ],
        },
        {
          dayNo: 6,
          items: [{ placeId: place(1).id, start: '10:00', end: '11:00', outdoor: false }],
        },
      ],
    };
    const plan = await testPlanService().createDraftPlan(tripId, draft);

    expect(rules(plan.validation.errors)).toEqual([
      'day_outside_trip',
      'duplicate_place',
      'time_overlap',
    ]);
  });

  it('refuses place IDs that are not known places, and saves nothing', async () => {
    const unknown = '01a26eff-0000-7000-8000-00000000abcd';
    const draft = goodDraft();
    draft.days[1]?.items.push({
      placeId: unknown,
      start: '13:00',
      end: '14:00',
      outdoor: false,
      travelFromPrevious: 'walking',
    });

    await expect(testPlanService().createDraftPlan(tripId, draft)).rejects.toMatchObject({
      status: 422,
      code: 'UNKNOWN_PLACE',
      details: { placeIds: [unknown] },
    });
    await expect(testPrisma().plan.count()).resolves.toBe(0);
  });

  it('asks the routing provider for each leg, with the mode the plan states', async () => {
    const asked: string[] = [];
    const routing: RoutingProvider = {
      travel(from, to, profile) {
        asked.push(`${from.placeId}→${to.placeId} ${profile}`);
        return Promise.resolve({ durationS: 600, distanceM: 2000, estimated: false });
      },
    };
    const plan = await testPlanService({ routingProvider: routing }).createDraftPlan(
      tripId,
      goodDraft(),
    );

    expect(asked).toEqual([`${place(0).id}→${place(1).id} driving`]);
    expect(rules(plan.validation.warnings)).not.toContain('estimated_travel_time');
  });
});

describe('weather in the report', () => {
  it('warns about rain on a day with an outdoor item', async () => {
    const weather = scriptedWeather({ '2027-04-03': rainChance('2027-04-03', 70) });
    const plan = await testPlanService({ weatherProvider: weather }).createDraftPlan(
      tripId,
      goodDraft(),
    );

    expect(plan.validation.warnings.find((issue) => issue.rule === 'rain_risk')).toMatchObject({
      dayNo: 2,
      details: { date: '2027-04-03', precipitationProbabilityPct: 70 },
    });
    // Only the day with an outdoor item needs a forecast.
    expect(weather.calls).toEqual(['2027-04-03']);
  });

  it('stops asking after the weather service fails, and says so', async () => {
    const draft = goodDraft();
    draft.days.push({
      dayNo: 3,
      items: [{ placeId: place(3).id, start: '10:00', end: '11:00', outdoor: true }],
    });
    const weather = scriptedWeather({ '2027-04-03': 'fail' });
    const plan = await testPlanService({ weatherProvider: weather }).createDraftPlan(tripId, draft);

    expect(weather.calls).toEqual(['2027-04-03']);
    const reasons = plan.validation.warnings
      .filter((issue) => issue.rule === 'forecast_not_available')
      .map((issue) => issue.details?.reason);
    expect(reasons).toEqual(['service_unavailable', 'service_unavailable']);
  });
});

describe('PATCH /plan-items/:id', () => {
  let plan: PlanView;
  const itemId = (day: number, position: number) => {
    const found = plan.days.find((d) => d.dayNo === day)?.items[position - 1];
    if (!found) throw new Error('no such item');
    return found.id;
  };

  beforeEach(async () => {
    plan = await testPlanService().createDraftPlan(tripId, goodDraft());
  });

  it('lets an editor enter a cost, marked as entered by a user, and re-validates', async () => {
    const res = await editor
      .patch(`/api/plan-items/${itemId(1, 1)}`)
      .send({ costPerPerson: '450.5' });

    expect(res.status).toBe(200);
    const updated = res.body.plan as PlanView;
    expect(updated.days[0]?.items[0]).toMatchObject({
      costPerPerson: '450.50',
      costSource: 'user',
    });
    const unknown = updated.validation.warnings.find((issue) => issue.rule === 'unknown_cost');
    expect(unknown?.itemIds).toEqual([itemId(1, 2), itemId(2, 1)]);
    expect(updated.validation.totals.knownItemCostsPerPerson).toBe('450.50');
    expect(Date.parse(updated.validation.validatedAt)).toBeGreaterThanOrEqual(
      Date.parse(plan.validation.validatedAt),
    );
  });

  it('turns the plan over budget when a cost passes the lowest member budget', async () => {
    await setBudget(owner, '5000');
    await setBudget(editor, '1000');
    const res = await owner
      .patch(`/api/plan-items/${itemId(2, 1)}`)
      .send({ costPerPerson: '1000.01' });

    expect(rules(res.body.plan.validation.errors)).toEqual(['over_budget']);
    expect(res.body.plan.validation.totals).toMatchObject({
      lowestMemberBudget: '1000.00',
      totalPerPerson: '1000.01',
      withinBudget: false,
    });
  });

  it('clears a cost with null, and edits notes', async () => {
    await editor.patch(`/api/plan-items/${itemId(1, 1)}`).send({ costPerPerson: '100' });
    const res = await editor
      .patch(`/api/plan-items/${itemId(1, 1)}`)
      .send({ costPerPerson: null, notes: 'Closed on Mondays?' });

    expect(res.body.plan.days[0].items[0]).toMatchObject({
      costPerPerson: null,
      costSource: null,
      notes: 'Closed on Mondays?',
    });
  });

  it.each([
    { name: 'an empty body', body: {} },
    { name: 'a negative cost', body: { costPerPerson: '-5' } },
    { name: 'a cost as a JSON number', body: { costPerPerson: 450.5 } },
    { name: 'a cost source (always set by the server)', body: { costSource: 'user' } },
    { name: 'a new start time (times are the agent’s)', body: { start: '08:00' } },
    { name: 'notes with control characters', body: { notes: 'a\u0000b' } },
  ])('refuses $name', async ({ body }) => {
    const res = await editor.patch(`/api/plan-items/${itemId(1, 1)}`).send(body);
    expect(res.status).toBe(400);
  });
});

describe('POST /plans/:id/accept', () => {
  const service = () => testPlanService();

  it('accepts a plan without errors and supersedes the one accepted before', async () => {
    const first = await service().createDraftPlan(tripId, goodDraft());
    const second = await service().createDraftPlan(tripId, goodDraft());

    const accept1 = await owner.post(`/api/plans/${first.id}/accept`);
    expect(accept1.status).toBe(200);
    expect(accept1.body.plan.status).toBe('accepted');

    const accept2 = await owner.post(`/api/plans/${second.id}/accept`);
    expect(accept2.status).toBe(200);
    const list = await owner.get(`/api/trips/${tripId}/plans`);
    expect(list.body.plans.map((p: { status: string }) => p.status)).toEqual([
      'accepted',
      'superseded',
    ]);
  });

  it('refuses a plan with errors, and keeps the fresh report', async () => {
    await setBudget(owner, '100');
    const plan = await service().createDraftPlan(tripId, goodDraft());
    const item = plan.days[0]?.items[0]?.id;
    await owner.patch(`/api/plan-items/${item}`).send({ costPerPerson: '150' });

    const res = await owner.post(`/api/plans/${plan.id}/accept`);

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'PLAN_HAS_ERRORS',
      details: { errors: [expect.objectContaining({ rule: 'over_budget' })] },
    });
    const after = await owner.get(`/api/plans/${plan.id}`);
    expect(after.body.plan.status).toBe('draft');
  });

  it('re-validates before accepting: a budget lowered after saving blocks it', async () => {
    const plan = await service().createDraftPlan(tripId, goodDraft());
    await owner
      .patch(`/api/plan-items/${plan.days[0]?.items[0]?.id}`)
      .send({ costPerPerson: '300' });
    expect(plan.validation.errors).toEqual([]);

    await setBudget(editor, '299.99'); // after the last validation

    const res = await owner.post(`/api/plans/${plan.id}/accept`);
    expect(res.status).toBe(409);
    const stored = await owner.get(`/api/plans/${plan.id}`);
    expect(rules(stored.body.plan.validation.errors)).toEqual(['over_budget']);
  });

  it.each([
    { name: 'the accepted plan again', status: 'accepted' },
    { name: 'a superseded plan', status: 'superseded' },
  ] as const)('refuses $name', async ({ status }) => {
    const plan = await service().createDraftPlan(tripId, goodDraft());
    await testPrisma().plan.update({ where: { id: plan.id }, data: { status } });

    const res = await owner.post(`/api/plans/${plan.id}/accept`);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PLAN_NOT_ACCEPTABLE');
  });

  it('lets members edit the accepted plan, but not superseded versions (D39)', async () => {
    const first = await service().createDraftPlan(tripId, goodDraft());
    const second = await service().createDraftPlan(tripId, goodDraft());
    await owner.post(`/api/plans/${first.id}/accept`);
    await owner.post(`/api/plans/${second.id}/accept`);

    const onAccepted = await editor
      .patch(`/api/plan-items/${second.days[0]?.items[0]?.id}`)
      .send({ costPerPerson: '200' });
    expect(onAccepted.status).toBe(200);

    const onSuperseded = await editor
      .patch(`/api/plan-items/${first.days[0]?.items[0]?.id}`)
      .send({ costPerPerson: '200' });
    expect(onSuperseded.status).toBe(409);
    expect(onSuperseded.body.error.code).toBe('PLAN_READ_ONLY');
  });

  it('accepts only one of two plans accepted at the same moment', async () => {
    const first = await service().createDraftPlan(tripId, goodDraft());
    const second = await service().createDraftPlan(tripId, goodDraft());

    const results = await Promise.all([
      owner.post(`/api/plans/${first.id}/accept`),
      owner.post(`/api/plans/${second.id}/accept`),
    ]);

    expect(results.map((res) => res.status)).toEqual([200, 200]);
    const accepted = await testPrisma().plan.count({ where: { tripId, status: 'accepted' } });
    expect(accepted).toBe(1);
  });
});

describe('database rules', () => {
  it('allows at most one accepted plan per trip', async () => {
    const first = await testPlanService().createDraftPlan(tripId, goodDraft());
    const second = await testPlanService().createDraftPlan(tripId, goodDraft());
    await testPrisma().plan.update({ where: { id: first.id }, data: { status: 'accepted' } });

    await expect(
      testPrisma().plan.update({ where: { id: second.id }, data: { status: 'accepted' } }),
    ).rejects.toThrow();
  });

  it('refuses a cost without its source', async () => {
    const plan = await testPlanService().createDraftPlan(tripId, goodDraft());
    await expect(
      testPrisma().planItem.update({
        where: { id: plan.days[0]?.items[0]?.id },
        data: { estCostPerPerson: '10' },
      }),
    ).rejects.toThrow();
  });

  it('deletes plans with their trip', async () => {
    await testPlanService().createDraftPlan(tripId, goodDraft());
    await owner.delete(`/api/trips/${tripId}`);

    await expect(testPrisma().plan.count()).resolves.toBe(0);
    await expect(testPrisma().planItem.count()).resolves.toBe(0);
    await expect(testPrisma().planLeg.count()).resolves.toBe(0);
    // Places are shared map data and stay.
    await expect(testPrisma().place.count()).resolves.toBeGreaterThan(0);
  });
});

describe('the development script (scripts/plans)', () => {
  it('turns a plan file into a saved draft that reads back through the API', async () => {
    const text = JSON.stringify({
      days: [
        {
          dayNo: 1,
          items: [
            { placeId: place(0).id, start: '09:00', end: '10:00', outdoor: false },
            {
              placeId: place(1).id,
              // About 19 km from place 0: a feasible gap needs a car.
              start: '11:30',
              end: '12:30',
              outdoor: false,
              travelFromPrevious: 'driving',
            },
          ],
        },
      ],
    });
    const read = readDraftFile(text);
    if (!('draft' in read)) throw new Error(read.problems.join('; '));

    const saved = await testPlanService().createDraftPlan(tripId, read.draft);
    const res = await owner.get(`/api/plans/${saved.id}`);

    expect(res.status).toBe(200);
    expect(res.body.plan).toEqual(saved);
    expect(describeReport(saved.validation)).toContain('Errors: none');
  });

  it('explains what is wrong with a bad file', () => {
    expect(readDraftFile('{ not json')).toEqual({ problems: ['The file is not valid JSON.'] });
    const read = readDraftFile(
      JSON.stringify({ days: [{ dayNo: 1, items: [{ start: '9:00' }] }] }),
    );
    expect('problems' in read && read.problems).toEqual(
      expect.arrayContaining([
        'days.0.items.0.placeId: Invalid input: expected string, received undefined',
        expect.stringMatching(/^days\.0\.items\.0\.start: Use a 24-hour time/),
      ]),
    );
  });

  it('lists the stored places near the trip, nearest first', async () => {
    const listed = await listTripPlaces(testPrisma(), tripId);

    expect(listed.map((p) => p.id).sort()).toEqual(places.map((p) => p.id).sort());
    expect(listed.map((p) => p.km)).toEqual([...listed.map((p) => p.km)].sort((a, b) => a - b));
  });

  it('never prints control characters from map data', () => {
    expect(printable('Museum\u001b[2J\nName')).toBe('Museum?[2J?Name');
  });
});
