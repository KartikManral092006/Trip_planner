import { z } from 'zod';
import type { LatLon } from '../domain/geo.ts';
import { cached, cacheKey, type ApiCache } from './cache.ts';
import { ProviderError } from './errors.ts';
import { requestJson, type HttpDeps } from './http.ts';
import type { Limiter, SlotRule } from './rateLimiter.ts';
import type { DailyForecast, WeatherProvider } from './weather.ts';

/*
 * Open-Meteo forecast client. Terms: https://open-meteo.com/en/terms (DECISIONS.md P3):
 * non-commercial use only; 600 calls a minute, 5,000 an hour, 10,000 a day; attribution
 * "Weather data by Open-Meteo.com" next to the weather shown.
 *
 * One call fetches all 16 forecast days for a place; a date is then looked up in it.
 * Answers are cached for 3 hours by rounded coordinates.
 */

export const OPEN_METEO_BASE_URL = 'https://api.open-meteo.com';
// 1 s apart allows at most 3,600 calls an hour (limit 5,000); the daily cap stays below
// 10,000. With the cache, real use is far lower.
export const OPEN_METEO_RULE: SlotRule = { gapMs: 1000, dailyLimit: 8000 };
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const FORECAST_DAYS = 16; // the maximum (DECISIONS.md P3)
const DAILY_VARIABLES = [
  'precipitation_probability_max',
  'precipitation_sum',
  'temperature_2m_max',
];

/** Two decimals is about 1 km: close enough for a daily forecast, and shares cache entries. */
const roundCoordinate = (value: number) => Math.round(value * 100) / 100;

const value = z.number().nullable();
const forecastSchema = z
  .looseObject({
    timezone: z.string(),
    daily: z.looseObject({
      time: z.array(z.iso.date()).min(1),
      precipitation_probability_max: z.array(value),
      precipitation_sum: z.array(value),
      temperature_2m_max: z.array(value),
    }),
  })
  .refine(
    ({ daily }) =>
      [
        daily.precipitation_probability_max,
        daily.precipitation_sum,
        daily.temperature_2m_max,
      ].every((series) => series.length === daily.time.length),
    'Every daily series must have one value per day.',
  );

export function forecastParams(place: LatLon): Record<string, string> {
  return {
    latitude: String(roundCoordinate(place.lat)),
    longitude: String(roundCoordinate(place.lon)),
    daily: DAILY_VARIABLES.join(','),
    // Required with `daily`; "auto" uses the destination's time zone, so dates are local.
    timezone: 'auto',
    forecast_days: String(FORECAST_DAYS),
  };
}

export function parseForecast(body: unknown): DailyForecast[] {
  const parsed = forecastSchema.safeParse(body);
  if (!parsed.success) {
    throw new ProviderError(
      'openmeteo',
      'bad_response',
      "Open-Meteo's answer has an unexpected shape.",
      {
        cause: parsed.error,
      },
    );
  }
  const { daily } = parsed.data;
  return daily.time.map((date, i) => ({
    date,
    precipitationProbabilityMax: daily.precipitation_probability_max[i] ?? null,
    precipitationSumMm: daily.precipitation_sum[i] ?? null,
    temperatureMaxC: daily.temperature_2m_max[i] ?? null,
  }));
}

export interface OpenMeteoDeps {
  http: HttpDeps;
  cache: ApiCache;
  limiter: Limiter;
  userAgent: string;
  baseUrl?: string;
}

export function createOpenMeteoProvider(deps: OpenMeteoDeps): WeatherProvider {
  const { http, cache, limiter, userAgent } = deps;
  const baseUrl = deps.baseUrl ?? OPEN_METEO_BASE_URL;

  return {
    async forecastFor(place, date) {
      const params = forecastParams(place);
      const url = new URL('/v1/forecast', baseUrl);
      for (const [name, val] of Object.entries(params)) url.searchParams.set(name, val);

      const { response } = await cached(
        cache,
        http.logger,
        {
          provider: 'openmeteo',
          key: cacheKey('openmeteo', { path: url.pathname, ...params }),
          ttlMs: CACHE_TTL_MS,
        },
        async () => {
          const { body } = await requestJson(
            // No identification is required; we send one anyway as a courtesy.
            { provider: 'openmeteo', url, headers: { 'User-Agent': userAgent }, limiter },
            http,
          );
          parseForecast(body); // throws before caching if the shape is wrong
          return body;
        },
      );

      const days = parseForecast(response);
      const first = days[0];
      const last = days.at(-1);
      if (!first || !last) throw new Error('unreachable: the schema requires at least one day');
      // ISO dates compare correctly as strings.
      if (date < first.date) return { status: 'past', firstForecastDate: first.date };
      if (date > last.date) return { status: 'not_available_yet', lastForecastDate: last.date };
      const forecast = days.find((day) => day.date === date);
      if (!forecast) {
        throw new ProviderError(
          'openmeteo',
          'bad_response',
          `Open-Meteo skipped the date ${date}.`,
        );
      }
      return { status: 'available', forecast };
    },
  };
}
