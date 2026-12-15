import { afterAll, afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { createEventBus, type TripEvent } from '../../src/events/bus.ts';
import { startAlertListener, type AlertListener } from '../../src/events/alertListener.ts';
import { runForecastCheck } from '../../src/jobs/forecastCheck.ts';
import type { DraftPlan } from '../../src/planning/draftPlan.ts';
import { createPostgresCache } from '../../src/providers/cache.ts';
import { ProviderError } from '../../src/providers/errors.ts';
import { createLimiter, createMemorySlotStore } from '../../src/providers/rateLimiter.ts';
import { createOpenMeteoProvider } from '../../src/providers/weather.openmeteo.ts';
import type { WeatherProvider } from '../../src/providers/weather.ts';
import type { Services } from '../../src/services/index.ts';
import { rainChance } from '../helpers/fakeWeather.ts';
import { fakeFetch, fixtureBody, jsonResponse, type FakeFetch } from '../helpers/fakeFetch.ts';
import { recordingLogger } from '../helpers/logs.ts';
import {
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
 * The forecast re-check job (PLAN.md section 14: "the forecast job creating and resolving
 * alerts from fixtures"; D79). The weather comes from the recorded 16-day Kyoto forecast
 * (tests/fixtures/openmeteo/forecast-kyoto.json, recorded 2026-12-13, weather data by
 * Open-Meteo.com) through the real Open-Meteo client, so the rain chances are real ones:
 *
 *   12-15: 2%   12-16: 42%   12-17: 90%   12-18: 2%   ...   12-20: 93%   12-22: 10%
 *
 * Where a test needs a forecast that changes, scripted values are test inputs, not weather.
 */

const RECORDED_AT = new Date('2026-12-13T10:11:11.642Z');

let services: Services;
let owner: Client;
let tripId: string;
let places: { id: string }[];
let fetches: FakeFetch;
let listener: AlertListener | undefined;

beforeEach(resetDatabase);
afterEach(async () => {
  await listener?.stop();
  listener = undefined;
});
afterAll(disconnect);

/** The real Open-Meteo client answering from the recording, with the database cache. */
function recordedWeather(): WeatherProvider {
  fetches = fakeFetch(jsonResponse(fixtureBody('openmeteo/forecast-kyoto.json')));
  return createOpenMeteoProvider({
    http: {
      fetch: fetches.fetch,
      logger: recordingLogger().logger,
      sleep: () => Promise.resolve(),
    },
    cache: createPostgresCache(testPrisma()),
    userAgent: 'Tripwise/0.1.0 (contact@example.test)',
    limiter: createLimiter({
      provider: 'openmeteo',
      rule: { gapMs: 0 },
      store: createMemorySlotStore(),
      maxWaitMs: 60_000,
    }),
  });
}

/**
 * A 4-day Kyoto trip, 2026-12-15 to 2026-12-18, whose accepted plan has an outdoor item
 * on day 1 (2% rain), an indoor one on day 2, and an outdoor one on day 3 (90%).
 */
async function setup(weather: WeatherProvider = recordedWeather()) {
  const built = buildAppWithServices({ weatherProvider: weather });
  services = built.services;
  owner = (await signUp(built.app, 'Owner')).agent;
  tripId = await createTrip(owner, { startDate: '2026-12-15', endDate: '2026-12-18' });
  places = await searchMuseums(owner, tripId);
  const plan = await saveAndAccept(draft({ day1Outdoor: true, day3Outdoor: true }));
  return { weather, plan };
}

const placeId = (index: number) => {
  const found = places[index];
  if (!found) throw new Error(`The recorded search has no place ${index}`);
  return found.id;
};

const draft = (outdoor: { day1Outdoor: boolean; day3Outdoor: boolean }): DraftPlan => ({
  days: [
    {
      dayNo: 1,
      items: [{ placeId: placeId(0), start: '09:00', end: '11:00', outdoor: outdoor.day1Outdoor }],
    },
    { dayNo: 2, items: [{ placeId: placeId(1), start: '10:00', end: '12:00', outdoor: false }] },
    {
      dayNo: 3,
      items: [{ placeId: placeId(2), start: '10:00', end: '12:00', outdoor: outdoor.day3Outdoor }],
    },
  ],
});

async function saveAndAccept(plan: DraftPlan) {
  const saved = await services.planService.createDraftPlan(tripId, plan);
  expect((await owner.post(`/api/plans/${saved.id}/accept`)).status).toBe(200);
  return saved;
}

const itemOn = (plan: Awaited<ReturnType<typeof saveAndAccept>>, dayNo: number) => {
  const item = plan.days.find((day) => day.dayNo === dayNo)?.items[0];
  if (!item) throw new Error(`The plan has no item on day ${dayNo}`);
  return item.id;
};

function runJob(weather: WeatherProvider, now: Date = RECORDED_AT) {
  return runForecastCheck({
    prisma: testPrisma(),
    weather,
    plans: services.planService,
    logger: recordingLogger().logger,
    now: () => now,
  });
}

const openAlerts = () =>
  testPrisma().weatherAlert.findMany({ where: { resolved: false }, orderBy: { date: 'asc' } });

describe('creating alerts from the recorded forecast', () => {
  it('opens one alert for the outdoor item on the 90% day, with the values it read', async () => {
    const { weather, plan } = await setup();

    const result = await runJob(weather);

    expect(result).toEqual({
      tripsChecked: 1,
      tripsSkipped: 0,
      alertsCreated: 1,
      alertsResolved: 0,
    });
    const alerts = await openAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      tripId,
      planItemId: itemOn(plan, 3),
      date: new Date('2026-12-17T00:00:00.000Z'),
      reason: 'rain_risk',
      details: { precipitationProbabilityPct: 90, precipitationSumMm: 5.4 },
    });
    // One request for every day of the trip and every plan check (P3).
    expect(fetches.calls).toHaveLength(1);
    // The trip is flagged, and the plan's own report shows the same rain.
    const trip = (await owner.get(`/api/trips/${tripId}`)).body.trip;
    expect(trip.replan).toEqual({
      needed: true,
      acceptedVersionNo: 1,
      planErrors: 0,
      weatherAlerts: 1,
    });
    const report = (await owner.get(`/api/plans/${plan.id}`)).body.plan.validation;
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ rule: 'rain_risk', dayNo: 3 }),
    );
  });

  it('opens nothing new when it runs again', async () => {
    const { weather } = await setup();
    await runJob(weather);

    const again = await runJob(weather);

    expect(again).toMatchObject({ tripsChecked: 1, alertsCreated: 0, alertsResolved: 0 });
    expect(await openAlerts()).toHaveLength(1);
  });

  it('leaves out trips that start after the 16 forecast days', async () => {
    const { weather } = await setup();
    // The same trip seen from 20 days earlier: no forecast can reach it yet.
    const result = await runJob(weather, new Date('2026-11-23T10:00:00.000Z'));
    expect(result).toEqual({
      tripsChecked: 0,
      tripsSkipped: 0,
      alertsCreated: 0,
      alertsResolved: 0,
    });
    expect(await openAlerts()).toEqual([]);
  });
});

describe('resolving alerts', () => {
  it('moves the alert when the trip moves: 12-17 is resolved, the new 93% day gets one', async () => {
    const { weather, plan } = await setup();
    await runJob(weather);

    // Five days later: day 1 is now 12-20 (93%), day 3 is 12-22 (10%).
    const moved = await owner
      .patch(`/api/trips/${tripId}`)
      .send({ startDate: '2026-12-20', endDate: '2026-12-23' });
    expect(moved.status).toBe(200);
    const result = await runJob(weather);

    expect(result).toMatchObject({ alertsCreated: 1, alertsResolved: 1 });
    const alerts = await openAlerts();
    expect(alerts.map((alert) => [alert.planItemId, alert.date])).toEqual([
      [itemOn(plan, 1), new Date('2026-12-20T00:00:00.000Z')],
    ]);
    const resolved = await testPrisma().weatherAlert.findFirstOrThrow({
      where: { resolved: true },
    });
    expect(resolved.planItemId).toBe(itemOn(plan, 3));
    expect(resolved.resolvedAt).toEqual(RECORDED_AT);
  });

  it('resolves alerts on a plan that is no longer the accepted one', async () => {
    const { weather } = await setup();
    await runJob(weather);
    // Version 2 keeps day 3 indoors.
    await saveAndAccept(draft({ day1Outdoor: true, day3Outdoor: false }));

    const result = await runJob(weather);

    expect(result).toMatchObject({ alertsCreated: 0, alertsResolved: 1 });
    expect(await openAlerts()).toEqual([]);
  });

  it('resolves an alert whose day has passed, whatever the trip dates', async () => {
    const { weather } = await setup();
    // An earlier trip, 12-08 to 12-10: before the recording's first day, so in the past.
    // It ended before "today" (12-13), so only its open alert brings it into the check.
    await owner
      .patch(`/api/trips/${tripId}`)
      .send({ startDate: '2026-12-08', endDate: '2026-12-10' });
    const accepted = await testPrisma().plan.findFirstOrThrow({
      where: { tripId, status: 'accepted' },
      include: { items: { where: { dayNo: 1 } } },
    });
    const item = accepted.items[0];
    if (!item) throw new Error('The accepted plan has no day 1 item');
    await testPrisma().weatherAlert.create({
      data: {
        tripId,
        planItemId: item.id,
        date: new Date('2026-12-08'),
        reason: 'rain_risk',
        details: { precipitationProbabilityPct: 70 }, // a test input: an earlier run's alert
      },
    });

    const result = await runJob(weather);

    expect(result).toMatchObject({ tripsChecked: 1, alertsCreated: 0, alertsResolved: 1 });
    expect(await openAlerts()).toEqual([]);
  });

  it('resolves an alert when the chance of rain falls below 60% (test inputs)', async () => {
    const values: Record<string, number> = { '2026-12-17': 90 };
    const scripted: WeatherProvider = {
      forecastFor: (_place, date) => Promise.resolve(rainChance(date, values[date] ?? 0)),
    };
    await setup(scripted);
    await runJob(scripted);
    expect(await openAlerts()).toHaveLength(1);

    values['2026-12-17'] = 59;
    const result = await runJob(scripted);

    expect(result).toMatchObject({ alertsCreated: 0, alertsResolved: 1 });
    expect(await openAlerts()).toEqual([]);
  });

  it('leaves alerts alone when the weather service fails, and reports the trip', async () => {
    const { weather } = await setup();
    await runJob(weather);
    const broken: WeatherProvider = {
      forecastFor: () =>
        Promise.reject(new ProviderError('openmeteo', 'timeout', 'scripted failure')),
    };

    const result = await runJob(broken);

    expect(result).toEqual({
      tripsChecked: 0,
      tripsSkipped: 1,
      alertsCreated: 0,
      alertsResolved: 0,
    });
    expect(await openAlerts()).toHaveLength(1);
  });
});

describe('telling the API (Postgres NOTIFY)', () => {
  it('reaches the listener once the transaction commits, as alert.created and alert.resolved', async () => {
    const { weather } = await setup();
    const bus = createEventBus();
    const seen: TripEvent[] = [];
    bus.subscribe(tripId, (event) => seen.push(event));
    await new Promise<void>((resolve) => {
      listener = startAlertListener({
        connectionString: inject('databaseUrl'),
        events: bus,
        logger: recordingLogger().logger,
        onListening: resolve,
      });
    });

    await runJob(weather);
    const [created] = await openAlerts();
    await waitUntil(() => seen.length === 1);
    expect(seen).toEqual([{ type: 'alert.created', data: { alertId: created?.id } }]);

    await owner
      .patch(`/api/trips/${tripId}`)
      .send({ startDate: '2026-12-20', endDate: '2026-12-23' });
    await runJob(weather);
    await waitUntil(() => seen.length === 3);
    expect(
      seen
        .slice(1)
        .map((event) => event.type)
        .sort(),
    ).toEqual(['alert.created', 'alert.resolved']);
  });
});

async function waitUntil(condition: () => boolean, timeoutMs = 5_000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil: timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
