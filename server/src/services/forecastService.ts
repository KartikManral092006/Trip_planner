import type { PrismaClient } from '../db.ts';
import { addDays, formatDateOnly, tripLengthDays } from '../domain/dates.ts';
import type { LatLon } from '../domain/geo.ts';
import type { ForecastFact } from '../planning/validator.ts';
import { ProviderError } from '../providers/errors.ts';
import type { WeatherProvider } from '../providers/weather.ts';

/*
 * Weather for a trip's days (GET /trips/:id/forecast), shown on the Plan tab (PLAN.md
 * section 13, D70). The forecast comes from Open-Meteo through the weather provider,
 * which caches one answer per place for 3 hours (P3).
 */

/** One trip day's weather. A day beyond the forecast horizon is "not available yet", never a guess. */
export type DayForecast = { dayNo: number; date: string } & (
  | {
      status: 'available';
      rainChancePct: number | null;
      precipitationMm: number | null;
      maxTemperatureC: number | null;
    }
  | { status: 'not_available_yet'; lastForecastDate: string }
  | { status: 'past' }
  /** The weather service could not be reached. */
  | { status: 'unavailable' }
);

/**
 * Forecasts for several dates at one place, asked one at a time: the first answer fills
 * the cache and the others read it, so a cold cache costs one request, not one per date.
 * Once the service fails, the remaining dates are "unavailable" without asking again.
 */
export async function fetchForecasts(
  weather: WeatherProvider,
  destination: LatLon,
  dates: readonly string[],
): Promise<Record<string, ForecastFact>> {
  const forecasts: Record<string, ForecastFact> = {};
  let failed = false;
  for (const date of dates) {
    if (failed) {
      forecasts[date] = { status: 'unavailable' };
      continue;
    }
    try {
      forecasts[date] = await weather.forecastFor(destination, date);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      failed = true;
      forecasts[date] = { status: 'unavailable' };
    }
  }
  return forecasts;
}

function toDayForecast(dayNo: number, date: string, fact: ForecastFact): DayForecast {
  switch (fact.status) {
    case 'available':
      return {
        dayNo,
        date,
        status: 'available',
        rainChancePct: fact.forecast.precipitationProbabilityMax,
        precipitationMm: fact.forecast.precipitationSumMm,
        maxTemperatureC: fact.forecast.temperatureMaxC,
      };
    case 'not_available_yet':
      return { dayNo, date, status: 'not_available_yet', lastForecastDate: fact.lastForecastDate };
    case 'past':
      return { dayNo, date, status: 'past' };
    case 'unavailable':
      return { dayNo, date, status: 'unavailable' };
  }
}

export function createForecastService(deps: { prisma: PrismaClient; weather: WeatherProvider }) {
  const { prisma, weather } = deps;

  /** Every day of the trip, in order. */
  async function tripForecast(tripId: string): Promise<DayForecast[]> {
    const trip = await prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: { startDate: true, endDate: true, destLat: true, destLon: true },
    });
    const dates = Array.from({ length: tripLengthDays(trip.startDate, trip.endDate) }, (_, i) =>
      formatDateOnly(addDays(trip.startDate, i)),
    );
    const facts = await fetchForecasts(weather, { lat: trip.destLat, lon: trip.destLon }, dates);
    return dates.map((date, index) =>
      toDayForecast(index + 1, date, facts[date] ?? { status: 'unavailable' }),
    );
  }

  return { tripForecast };
}

export type ForecastService = ReturnType<typeof createForecastService>;
