import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ForecastLookup } from '../../src/providers/weather.ts';
import { NOT_YET, scriptedWeather } from '../helpers/fakeWeather.ts';
import { buildApp, createTrip, disconnect, resetDatabase, signUp } from '../helpers/testApp.ts';

/*
 * GET /trips/:id/forecast (D70): the weather for each day of a trip. Forecasts come from a
 * scripted provider: the values are test inputs, not weather data. Who may call the route
 * is checked with every other trip route in tripAccess.test.ts.
 */

beforeEach(resetDatabase);
afterAll(disconnect);

const forecast = (date: string, values: Partial<Record<'rain' | 'mm' | 'max', number | null>>) =>
  ({
    status: 'available',
    forecast: {
      date,
      precipitationProbabilityMax: values.rain ?? null,
      precipitationSumMm: values.mm ?? null,
      temperatureMaxC: values.max ?? null,
    },
  }) satisfies ForecastLookup;

async function tripWithWeather(weather: ReturnType<typeof scriptedWeather>) {
  const app = buildApp({ weatherProvider: weather });
  const { agent } = await signUp(app);
  const tripId = await createTrip(agent); // Kyoto, 2027-04-02 to 2027-04-05 (4 days)
  return { agent, tripId };
}

describe('GET /trips/:id/forecast', () => {
  it('gives every day of the trip, in order, as the weather service answered', async () => {
    const weather = scriptedWeather({
      '2027-04-02': { status: 'past', firstForecastDate: '2027-04-03' },
      '2027-04-03': forecast('2027-04-03', { rain: 40, mm: 1.2, max: 18.4 }),
      '2027-04-04': forecast('2027-04-04', { max: 21 }),
    });
    const { agent, tripId } = await tripWithWeather(weather);

    const res = await agent.get(`/api/trips/${tripId}/forecast`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      days: [
        { dayNo: 1, date: '2027-04-02', status: 'past' },
        {
          dayNo: 2,
          date: '2027-04-03',
          status: 'available',
          rainChancePct: 40,
          precipitationMm: 1.2,
          maxTemperatureC: 18.4,
        },
        {
          dayNo: 3,
          date: '2027-04-04',
          status: 'available',
          rainChancePct: null,
          precipitationMm: null,
          maxTemperatureC: 21,
        },
        {
          dayNo: 4,
          date: '2027-04-05',
          status: 'not_available_yet',
          lastForecastDate: NOT_YET.status === 'not_available_yet' ? NOT_YET.lastForecastDate : '',
        },
      ],
    });
    // One date at a time, so the first answer fills the cache for the others.
    expect(weather.calls).toEqual(['2027-04-02', '2027-04-03', '2027-04-04', '2027-04-05']);
  });

  it('marks the days unavailable once the weather service fails, without asking again', async () => {
    const weather = scriptedWeather({
      '2027-04-02': forecast('2027-04-02', { rain: 10, mm: 0, max: 19 }),
      '2027-04-03': 'fail',
    });
    const { agent, tripId } = await tripWithWeather(weather);

    const res = await agent.get(`/api/trips/${tripId}/forecast`);
    expect(res.status).toBe(200);
    expect(res.body.days.map((day: { status: string }) => day.status)).toEqual([
      'available',
      'unavailable',
      'unavailable',
      'unavailable',
    ]);
    expect(weather.calls).toEqual(['2027-04-02', '2027-04-03']);
  });
});
