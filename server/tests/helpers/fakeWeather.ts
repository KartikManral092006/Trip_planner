import { ProviderError } from '../../src/providers/errors.ts';
import type { ForecastLookup, WeatherProvider } from '../../src/providers/weather.ts';

/*
 * A weather provider that answers from a script, so plan tests never call Open-Meteo.
 * The forecast values tests put in it are test inputs, not weather data. The live client
 * is tested against a recorded answer in tests/unit/openmeteo.test.ts.
 */

export const NOT_YET: ForecastLookup = {
  status: 'not_available_yet',
  lastForecastDate: '2027-01-01',
};

export function scriptedWeather(
  byDate: Record<string, ForecastLookup | 'fail'> = {},
  otherwise: ForecastLookup = NOT_YET,
): WeatherProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    forecastFor(_place, date) {
      calls.push(date);
      const answer = byDate[date] ?? otherwise;
      if (answer === 'fail') {
        return Promise.reject(new ProviderError('openmeteo', 'timeout', 'scripted failure'));
      }
      return Promise.resolve(answer);
    },
  };
}

export function rainChance(date: string, pct: number): ForecastLookup {
  return {
    status: 'available',
    forecast: {
      date,
      precipitationProbabilityMax: pct,
      precipitationSumMm: 0,
      temperatureMaxC: 20,
    },
  };
}
