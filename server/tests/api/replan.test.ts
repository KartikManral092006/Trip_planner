import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { replanRequest } from '../../src/agent/replan.ts';
import type { TripEvent } from '../../src/events/bus.ts';
import type { DraftPlan } from '../../src/planning/draftPlan.ts';
import type { WeatherProvider } from '../../src/providers/weather.ts';
import type { Services } from '../../src/services/index.ts';
import { NO_REPLAN } from '../../src/services/planService.ts';
import { finishingLlm } from '../agent/mockLlm.ts';
import { rainChance, scriptedWeather } from '../helpers/fakeWeather.ts';
import {
  addMember,
  buildAppWithServices,
  createTrip,
  disconnect,
  resetDatabase,
  searchMuseums,
  signUp,
  TEST_PASSWORD,
  testPrisma,
  type Client,
} from '../helpers/testApp.ts';

/*
 * Re-checking plans when a trip fact changes, the re-plan flag, and the Re-plan button
 * (PLAN.md section 11, D76, D78). Real routes and services on the test database; places
 * from the recorded Kyoto museum search. Budgets, paces and forecasts are test inputs.
 */

let built: { app: ReturnType<typeof buildAppWithServices>['app']; services: Services };
let owner: Client;
let editor: Client;
let tripId: string;
let places: { id: string }[];

beforeEach(resetDatabase);
afterEach(async () => {
  await built.services.agentRunner.shutdown(1_000);
  await built.services.agentRunner.idle();
});
afterAll(disconnect);

/**
 * A 4-day Kyoto trip (2027-04-02 to 2027-04-05) with an owner and an editor. Both are on a
 * packed pace (10 h a day) with 10,000 each, and food is 1,000 a day: the plan below
 * fits exactly that, so each test changes one fact and sees what follows.
 */
async function setup(options: { weather?: WeatherProvider; withLlm?: boolean } = {}) {
  built = buildAppWithServices({
    ...(options.weather ? { weatherProvider: options.weather } : {}),
    llm: options.withLlm ? finishingLlm() : null,
  });
  owner = (await signUp(built.app, 'Owner')).agent;
  editor = (await signUp(built.app, 'Editor')).agent;
  tripId = await createTrip(owner);
  await addMember(owner, tripId, editor, 'editor');
  places = await searchMuseums(owner, tripId);
  for (const agent of [owner, editor]) {
    const res = await agent
      .patch(`/api/trips/${tripId}/members/me`)
      .send({ budgetPerPerson: '10000.00', pace: 'packed' });
    expect(res.status).toBe(200);
  }
  expect(
    (await owner.put(`/api/trips/${tripId}/category-budgets`).send({ food: '1000.00' })).status,
  ).toBe(200);
}

const placeId = (index: number) => {
  const found = places[index];
  if (!found) throw new Error(`The recorded search has no place ${index}`);
  return found.id;
};

/** Day 1 is 9 hours (over a normal pace's 8, within packed's 10); day 2 is outdoors. */
const longDay = (): DraftPlan => ({
  days: [
    { dayNo: 1, items: [{ placeId: placeId(0), start: '08:00', end: '17:00', outdoor: false }] },
    { dayNo: 2, items: [{ placeId: placeId(1), start: '10:00', end: '12:00', outdoor: true }] },
  ],
});

async function saveDraft() {
  return built.services.planService.createDraftPlan(tripId, longDay());
}

async function saveAndAccept() {
  const plan = await saveDraft();
  expect(plan.validation.errors).toEqual([]);
  const res = await owner.post(`/api/plans/${plan.id}/accept`);
  expect(res.status).toBe(200);
  return plan;
}

const errorRules = async (planId: string) =>
  ((await owner.get(`/api/plans/${planId}`)).body.plan.validation.errors as { rule: string }[]).map(
    (issue) => issue.rule,
  );

const replanOf = async (agent: Client = owner) => {
  const res = await agent.get(`/api/trips/${tripId}`);
  expect(res.status).toBe(200);
  return res.body.trip.replan as typeof NO_REPLAN;
};

const flagged = (planErrors: number, weatherAlerts = 0) => ({
  needed: true,
  acceptedVersionNo: 1,
  planErrors,
  weatherAlerts,
});
const clear = { needed: false, acceptedVersionNo: 1, planErrors: 0, weatherAlerts: 0 };

describe('a changed trip fact re-checks the accepted plan (PLAN.md section 11)', () => {
  it('flags the trip when shorter dates leave a day outside it, and clears it after', async () => {
    await setup();
    const plan = await saveAndAccept();
    expect(await replanOf()).toEqual(clear);

    const shorter = await owner.patch(`/api/trips/${tripId}`).send({ endDate: '2027-04-02' });
    expect(shorter.status).toBe(200);
    // The answer to the change already carries the flag.
    expect(shorter.body.trip.replan).toEqual(flagged(1));
    expect(await errorRules(plan.id)).toEqual(['day_outside_trip']);
    // Every member sees it, in the trip and in the list of trips.
    expect(await replanOf(editor)).toEqual(flagged(1));
    const list = await editor.get('/api/trips');
    expect(list.body.trips[0].replan).toEqual(flagged(1));

    await owner.patch(`/api/trips/${tripId}`).send({ endDate: '2027-04-05' });
    expect(await replanOf()).toEqual(clear);
  });

  it('flags a lowered member budget, and a category budget raised past the lowest one', async () => {
    await setup();
    const plan = await saveAndAccept();

    // 4 days of food at 1,000 is 4,000 a person.
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson: '3000.00' });
    expect(await errorRules(plan.id)).toEqual(['over_budget']);
    expect(await replanOf()).toEqual(flagged(1));
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson: '10000.00' });
    expect(await replanOf()).toEqual(clear);

    await owner.put(`/api/trips/${tripId}/category-budgets`).send({ food: '3000.00' });
    expect(await errorRules(plan.id)).toEqual(['over_budget']);
    await owner.put(`/api/trips/${tripId}/category-budgets`).send({});
    expect(await replanOf()).toEqual(clear);
  });

  it('flags a slower pace, and clears when the owner removes that member', async () => {
    await setup();
    const plan = await saveAndAccept();
    const editorId = (await editor.get('/api/auth/me')).body.user.id as string;

    await editor.patch(`/api/trips/${tripId}/members/me`).send({ pace: 'relaxed' });
    expect(await errorRules(plan.id)).toEqual(['day_too_long']);

    expect((await owner.delete(`/api/trips/${tripId}/members/${editorId}`)).status).toBe(204);
    expect(await errorRules(plan.id)).toEqual([]);
    expect(await replanOf()).toEqual(clear);
  });

  it('flags a member who joins at a normal pace, and clears when they leave', async () => {
    await setup();
    const plan = await saveAndAccept();
    const newcomer = (await signUp(built.app, 'Newcomer')).agent;

    await addMember(owner, tripId, newcomer, 'viewer');
    expect(await errorRules(plan.id)).toEqual(['day_too_long']);
    const report = (await owner.get(`/api/plans/${plan.id}`)).body.plan.validation;
    expect(report.warnings.map((issue: { rule: string }) => issue.rule)).toContain(
      'missing_member_budget',
    );

    expect((await newcomer.delete(`/api/trips/${tripId}/members/me`)).status).toBe(204);
    expect(await replanOf()).toEqual(clear);
  });

  it('re-checks every trip a deleted account was in', async () => {
    await setup();
    await saveAndAccept();
    const newcomer = (await signUp(built.app, 'Newcomer')).agent;
    await addMember(owner, tripId, newcomer, 'viewer');
    expect(await replanOf()).toEqual(flagged(1));

    const res = await newcomer.delete('/api/auth/me').send({ password: TEST_PASSWORD });
    expect(res.status).toBe(204);
    expect(await replanOf()).toEqual(clear);
  });

  it('looks up the forecast for the new dates', async () => {
    const weather = scriptedWeather({ '2027-04-10': rainChance('2027-04-10', 80) });
    await setup({ weather });
    const plan = await saveAndAccept();

    // A week later: day 2, the outdoor one, is now 2027-04-10.
    await owner
      .patch(`/api/trips/${tripId}`)
      .send({ startDate: '2027-04-09', endDate: '2027-04-12' });
    expect(weather.calls).toContain('2027-04-10');
    const report = (await owner.get(`/api/plans/${plan.id}`)).body.plan.validation;
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ rule: 'rain_risk', dayNo: 2 }),
    );
    // A warning is shown, but it does not flag the trip: only errors and alerts do (D76).
    expect(await replanOf()).toEqual(clear);
  });

  it('fetches the forecast again when the dates change while it is being fetched', async () => {
    const scripted = scriptedWeather({ '2027-04-10': rainChance('2027-04-10', 80) });
    let moveDuringNextLookup = false;
    const weather: WeatherProvider = {
      async forecastFor(place, date) {
        if (moveDuringNextLookup) {
          // Another request moves the trip a week later while this lookup waits.
          moveDuringNextLookup = false;
          await testPrisma().trip.update({
            where: { id: tripId },
            data: { startDate: new Date('2027-04-09'), endDate: new Date('2027-04-12') },
          });
        }
        return scripted.forecastFor(place, date);
      },
    };
    await setup({ weather });
    const plan = await saveAndAccept();

    moveDuringNextLookup = true;
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson: '9000.00' });
    // Checked against the forecast for the new dates, not "unavailable" for missing ones.
    const report = (await owner.get(`/api/plans/${plan.id}`)).body.plan.validation;
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ rule: 'rain_risk', dayNo: 2 }),
    );
    expect(report.warnings).not.toContainEqual(
      expect.objectContaining({ rule: 'forecast_not_available' }),
    );
  });

  it('re-checks drafts too, never superseded versions', async () => {
    await setup();
    const first = await saveAndAccept();
    const second = await saveDraft();
    expect((await owner.post(`/api/plans/${second.id}/accept`)).status).toBe(200);
    const draft = await saveDraft();

    await editor.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson: '3000.00' });
    expect(await errorRules(first.id)).toEqual([]); // superseded: history, left alone
    expect(await errorRules(second.id)).toEqual(['over_budget']);
    expect(await errorRules(draft.id)).toEqual(['over_budget']);
    expect(await replanOf()).toEqual({ ...flagged(1), acceptedVersionNo: 2 });
  });

  it('checks nothing for a new title or new interests, which the validator does not read', async () => {
    await setup();
    const plan = await saveAndAccept();
    const before = (await owner.get(`/api/plans/${plan.id}`)).body.plan.validation.validatedAt;

    await owner.patch(`/api/trips/${tripId}`).send({ title: 'Kyoto again' });
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ interests: ['museums_art'] });
    const after = (await owner.get(`/api/plans/${plan.id}`)).body.plan.validation.validatedAt;
    expect(after).toBe(before);
  });

  it('tells open pages which plans were checked, and asks no forecast when there is no plan', async () => {
    const weather = scriptedWeather();
    await setup({ weather });
    const seen: TripEvent[] = [];
    built.services.events.subscribe(tripId, (event) => seen.push(event));

    // Preferences set before any plan exists: nothing to check, nothing to fetch.
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson: '9000.00' });
    expect(weather.calls).toEqual([]);
    expect(seen.filter((event) => event.type === 'plans.revalidated')).toEqual([]);

    const plan = await saveAndAccept();
    const draft = await saveDraft();
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ pace: 'normal' });
    const checked = seen.filter((event) => event.type === 'plans.revalidated');
    expect(checked).toEqual([
      { type: 'plans.revalidated', data: { planIds: [plan.id, draft.id] } },
    ]);
  });
});

describe('weather alerts flag the trip (D76)', () => {
  async function alertOn(itemId: string, resolved = false) {
    await testPrisma().weatherAlert.create({
      data: {
        tripId,
        planItemId: itemId,
        date: new Date('2027-04-03'),
        reason: 'rain_risk',
        details: { precipitationProbabilityPct: 80 },
        resolved,
        resolvedAt: resolved ? new Date() : null,
      },
    });
  }
  const outdoorItemOf = (plan: Awaited<ReturnType<typeof saveDraft>>) => {
    const item = plan.days[1]?.items[0];
    if (!item) throw new Error('The plan has no day 2 item');
    return item.id;
  };

  it('counts open alerts on the accepted plan only', async () => {
    await setup();
    const first = await saveAndAccept();
    await alertOn(outdoorItemOf(first));
    await alertOn(outdoorItemOf(first), true);
    expect(await replanOf()).toEqual(flagged(0, 1));

    // Once another version is accepted, alerts on the old one no longer count.
    const second = await saveDraft();
    expect((await owner.post(`/api/plans/${second.id}/accept`)).status).toBe(200);
    expect(await replanOf()).toEqual({ ...clear, acceptedVersionNo: 2 });
  });

  it('gives a trip with no accepted plan no flag', async () => {
    await setup();
    const draft = await saveDraft();
    await alertOn(outdoorItemOf(draft));
    expect(await replanOf()).toEqual(NO_REPLAN);
  });
});

describe('the Re-plan button: POST /trips/:id/agent/runs with { replan: true } (D78)', () => {
  const replan = (agent: Client) =>
    agent.post(`/api/trips/${tripId}/agent/runs`).send({ replan: true });

  it('refuses when nothing needs re-planning, and starts no run', async () => {
    await setup({ withLlm: true });
    await saveAndAccept();
    const res = await replan(owner);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REPLAN_NOT_NEEDED');
    expect(await testPrisma().agentRun.count()).toBe(0);
  });

  it('starts a constraint_change run with a request the server wrote', async () => {
    await setup({ withLlm: true });
    await saveAndAccept();
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ budgetPerPerson: '3000.00' });

    const res = await replan(editor);
    expect(res.status).toBe(202);
    expect(res.body.run.trigger).toBe('constraint_change');
    await built.services.agentRunner.idle();
    const messages = (await owner.get(`/api/trips/${tripId}/messages`)).body.messages;
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: replanRequest(flagged(1)),
      runId: res.body.run.id,
    });
  });

  it('starts a forecast_alert run when only a weather alert is open', async () => {
    await setup({ withLlm: true });
    const plan = await saveAndAccept();
    const item = plan.days[1]?.items[0];
    if (!item) throw new Error('The plan has no day 2 item');
    await testPrisma().weatherAlert.create({
      data: {
        tripId,
        planItemId: item.id,
        date: new Date('2027-04-03'),
        reason: 'rain_risk',
        details: {},
      },
    });

    const res = await replan(owner);
    expect(res.status).toBe(202);
    expect(res.body.run.trigger).toBe('forecast_alert');
  });

  it('is for owners and editors, and takes nothing but replan: true', async () => {
    await setup({ withLlm: true });
    await saveAndAccept();
    await editor.patch(`/api/trips/${tripId}/members/me`).send({ pace: 'relaxed' });
    const viewer = (await signUp(built.app, 'Viewer')).agent;
    await addMember(owner, tripId, viewer, 'viewer');

    expect((await replan(viewer)).status).toBe(403);
    for (const body of [{ replan: false }, { replan: true, message: 'Also add a temple' }]) {
      const res = await owner.post(`/api/trips/${tripId}/agent/runs`).send(body);
      expect(res.status).toBe(400);
    }
  });
});
