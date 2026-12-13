import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryCache } from '../../src/providers/cache.ts';
import { createLimiter, createMemorySlotStore } from '../../src/providers/rateLimiter.ts';
import { createOpenMeteoProvider, forecastParams } from '../../src/providers/weather.openmeteo.ts';
import { fakeFetch, fixtureBody, jsonResponse, type Scripted } from '../helpers/fakeFetch.ts';
import { recordingLogger } from '../helpers/logs.ts';

/*
 * The Open-Meteo client against a real recorded 16-day forecast for Kyoto
 * (tests/fixtures/openmeteo/forecast-kyoto.json). Weather data by Open-Meteo.com.
 */

interface Forecast {
  daily: {
    time: string[];
    precipitation_probability_max: (number | null)[];
    precipitation_sum: (number | null)[];
    temperature_2m_max: (number | null)[];
  };
}

const recorded = () => structuredClone(fixtureBody('openmeteo/forecast-kyoto.json')) as Forecast;
const KYOTO = { lat: 35.0116, lon: 135.7681 };

function setup(...script: Scripted[]) {
  const fake = fakeFetch(...script);
  const provider = createOpenMeteoProvider({
    http: { fetch: fake.fetch, logger: recordingLogger().logger, sleep: () => Promise.resolve() },
    cache: createMemoryCache(),
    userAgent: 'Tripwise/0.1.0 (contact@example.test)',
    limiter: createLimiter({
      provider: 'openmeteo',
      rule: { gapMs: 0 },
      store: createMemorySlotStore(),
      maxWaitMs: 60_000,
    }),
  });
  return { provider, fake };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('request', () => {
  it('asks for the three daily values, 16 days, in local time, at rounded coordinates', async () => {
    const { provider, fake } = setup(jsonResponse(recorded()));

    await provider.forecastFor({ lat: 35.01163, lon: 135.76806 }, '2026-12-15');

    const url = fake.calls[0]?.url;
    expect(url?.origin + (url?.pathname ?? '')).toBe('https://api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      latitude: '35.01',
      longitude: '135.77',
      daily: 'precipitation_probability_max,precipitation_sum,temperature_2m_max',
      timezone: 'auto',
      forecast_days: '16',
    });
  });

  it('rounds to two decimals, so nearby places share a cache entry', () => {
    expect(forecastParams({ lat: 35.0149, lon: 135.7651 })).toEqual(forecastParams(KYOTO));
    expect(forecastParams({ lat: 35.0151, lon: 135.7681 })).not.toEqual(forecastParams(KYOTO));
  });
});

describe('lookup by date', () => {
  const body = recorded();
  const { time } = body.daily;
  const first = time[0] ?? '';
  const last = time.at(-1) ?? '';

  it('returns the day from the recorded forecast', async () => {
    const { provider } = setup(jsonResponse(body));
    const date = time[2] ?? '';

    await expect(provider.forecastFor(KYOTO, date)).resolves.toEqual({
      status: 'available',
      forecast: {
        date,
        precipitationProbabilityMax: body.daily.precipitation_probability_max[2],
        precipitationSumMm: body.daily.precipitation_sum[2],
        temperatureMaxC: body.daily.temperature_2m_max[2],
      },
    });
  });

  it.each([
    { name: 'the first day', date: first, status: 'available' },
    { name: 'the last day', date: last, status: 'available' },
    { name: 'the day after the last', date: '2026-12-29', status: 'not_available_yet' },
    { name: 'a year later', date: '2027-12-01', status: 'not_available_yet' },
    { name: 'the day before the first', date: '2026-12-12', status: 'past' },
  ])('$name ($date): $status', async ({ date, status }) => {
    expect(time).toHaveLength(16);
    const { provider } = setup(jsonResponse(body));

    await expect(provider.forecastFor(KYOTO, date)).resolves.toMatchObject({ status });
  });

  it('says how far the forecast reaches, instead of guessing', async () => {
    const { provider } = setup(jsonResponse(body));

    await expect(provider.forecastFor(KYOTO, '2027-01-20')).resolves.toEqual({
      status: 'not_available_yet',
      lastForecastDate: last,
    });
  });

  it('keeps a missing value as null', async () => {
    const withGap = recorded();
    withGap.daily.precipitation_probability_max[0] = null;
    const { provider } = setup(jsonResponse(withGap));

    const lookup = await provider.forecastFor(KYOTO, first);

    expect(lookup).toMatchObject({ forecast: { precipitationProbabilityMax: null } });
  });
});

describe('cache', () => {
  it('fetches once for several dates at the same place', async () => {
    const { provider, fake } = setup(jsonResponse(recorded()));

    await provider.forecastFor(KYOTO, '2026-12-14');
    await provider.forecastFor({ lat: 35.0149, lon: 135.7651 }, '2026-12-20');

    expect(fake.calls).toHaveLength(1);
  });

  it('fetches again after 3 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-13T01:00:00Z') });
    const { provider, fake } = setup(jsonResponse(recorded()), jsonResponse(recorded()));

    await provider.forecastFor(KYOTO, '2026-12-14');
    vi.setSystemTime(new Date('2026-12-13T03:59:59Z'));
    await provider.forecastFor(KYOTO, '2026-12-14');
    expect(fake.calls).toHaveLength(1);

    vi.setSystemTime(new Date('2026-12-13T04:00:00Z'));
    await provider.forecastFor(KYOTO, '2026-12-14');
    expect(fake.calls).toHaveLength(2);
  });
});

describe('unexpected answers', () => {
  it('rejects series of different lengths', async () => {
    const broken = recorded();
    broken.daily.temperature_2m_max.pop();
    const { provider } = setup(jsonResponse(broken));

    await expect(provider.forecastFor(KYOTO, '2026-12-14')).rejects.toMatchObject({
      kind: 'bad_response',
      provider: 'openmeteo',
    });
  });

  it('turns an HTTP 400 into a provider error, without retrying', async () => {
    const { provider, fake } = setup(jsonResponse({ error: true, reason: 'Invalid' }, 400));

    await expect(provider.forecastFor(KYOTO, '2026-12-14')).rejects.toMatchObject({
      kind: 'http',
      status: 400,
    });
    expect(fake.calls).toHaveLength(1);
  });
});
