import type { LatLon } from '../domain/geo.ts';

/*
 * The weather provider interface (PLAN.md section 10). The answer for a date beyond the
 * forecast horizon is "not available yet", never a guess.
 */

export interface DailyForecast {
  /** Local date at the destination, YYYY-MM-DD. */
  date: string;
  /** Highest chance of precipitation during the day, 0 to 100. */
  precipitationProbabilityMax: number | null;
  precipitationSumMm: number | null;
  temperatureMaxC: number | null;
}

export type ForecastLookup =
  | { status: 'available'; forecast: DailyForecast }
  /** The date is after the last forecast day. */
  | { status: 'not_available_yet'; lastForecastDate: string }
  /** The date is before the first forecast day (today at the destination). */
  | { status: 'past'; firstForecastDate: string };

export interface WeatherProvider {
  forecastFor(place: LatLon, date: string): Promise<ForecastLookup>;
}
