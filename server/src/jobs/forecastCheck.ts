import type { PrismaClient } from '../db.ts';
import { addDays, formatDateOnly, parseDateOnly, tripLengthDays } from '../domain/dates.ts';
import type { Logger } from '../lib/logger.ts';
import { VALIDATION_SETTINGS } from '../planning/settings.ts';
import { dateOfDay, type ForecastFact } from '../planning/validator.ts';
import type { WeatherProvider } from '../providers/weather.ts';
import { fetchForecasts } from '../services/forecastService.ts';
import type { PlanService } from '../services/planService.ts';

/*
 * The forecast re-check (PLAN.md sections 5 and 14; D76, D79). GitHub Actions runs it on
 * a schedule against the database directly, outside the API process.
 *
 * For each trip with an accepted plan that may have a forecast, it asks for the forecast
 * and keeps one open alert per outdoor item whose day is likely to be rainy, at the same
 * threshold as the validator's rain warning. An alert is resolved when that stops being
 * true: the chance fell, the day passed, or the item moved or left the accepted plan.
 * Then the trip's plans are re-checked, so their reports show the same forecast.
 *
 * Each new or resolved alert sends a Postgres NOTIFY. It is delivered when the trip's
 * transaction commits, and the API turns it into a live event (src/events/alertListener.ts).
 */

/** The NOTIFY channel shared with the API's listener. */
export const ALERT_CHANNEL = 'tripwise_weather_alerts';

/** One notice per alert; IDs only, like every live event (D49). Must stay under 8000 bytes. */
export interface AlertNotice {
  tripId: string;
  alertId: string;
  kind: 'created' | 'resolved';
}

/** Open-Meteo's longest forecast (P3): a trip that starts later cannot have one yet. */
const FORECAST_DAYS = 16;

export interface ForecastCheckResult {
  tripsChecked: number;
  /** The weather service failed for these: their alerts were left as they were. */
  tripsSkipped: number;
  alertsCreated: number;
  alertsResolved: number;
}

type TripOutcome =
  | { kind: 'checked'; created: number; resolved: number }
  | { kind: 'skipped'; why: 'weather_unavailable' | 'dates_changed' | 'trip_deleted' };

export async function runForecastCheck(deps: {
  prisma: PrismaClient;
  weather: WeatherProvider;
  plans: Pick<PlanService, 'revalidateTrip'>;
  logger: Logger;
  now?: () => Date;
  rainProbabilityPct?: number;
}): Promise<ForecastCheckResult> {
  const { prisma, weather, plans, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const threshold = deps.rainProbabilityPct ?? VALIDATION_SETTINGS.rainProbabilityPct;

  // Calendar dates, no time zone (domain/dates.ts). One day either side of "today" in UTC
  // covers every destination's local today; the weather service decides what is past.
  const today = parseDateOnly(formatDateOnly(now()));
  const trips = await prisma.trip.findMany({
    where: {
      OR: [
        {
          plans: { some: { status: 'accepted' } },
          endDate: { gte: addDays(today, -1) },
          startDate: { lte: addDays(today, FORECAST_DAYS) },
        },
        // Whatever its dates, a trip with an open alert is checked, so the alert can close.
        { weatherAlerts: { some: { resolved: false } } },
      ],
    },
    select: { id: true },
    orderBy: { startDate: 'asc' },
  });

  async function checkTrip(tripId: string): Promise<TripOutcome> {
    const trip = await prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) return { kind: 'skipped', why: 'trip_deleted' };
    const startDate = formatDateOnly(trip.startDate);
    const endDate = formatDateOnly(trip.endDate);
    const days = tripLengthDays(trip.startDate, trip.endDate);
    // Every trip day: one cached answer covers them all (P3), and the plan may change.
    const forecasts = await fetchForecasts(
      weather,
      { lat: trip.destLat, lon: trip.destLon },
      Array.from({ length: days }, (_, index) => dateOfDay(startDate, index + 1)),
    );
    // No forecast is no reason to close an alert: leave this trip until the next run.
    if (Object.values(forecasts).some((fact) => fact.status === 'unavailable')) {
      return { kind: 'skipped', why: 'weather_unavailable' };
    }

    const outcome = await prisma.$transaction(async (tx): Promise<TripOutcome> => {
      // The same lock as saving, accepting and re-checking plans (D78).
      const locked = await tx.$queryRaw<{ start_date: Date; end_date: Date }[]>`
        SELECT start_date, end_date FROM trips WHERE id = ${tripId}::uuid FOR UPDATE`;
      const row = locked[0];
      if (!row) return { kind: 'skipped', why: 'trip_deleted' };
      if (
        formatDateOnly(row.start_date) !== startDate ||
        formatDateOnly(row.end_date) !== endDate
      ) {
        return { kind: 'skipped', why: 'dates_changed' }; // the next run sees the new dates
      }

      const accepted = await tx.plan.findFirst({
        where: { tripId, status: 'accepted' },
        select: { items: { select: { id: true, dayNo: true, outdoor: true } } },
      });
      const wanted = new Map<string, { date: string; details: RainDetails }>();
      for (const item of accepted?.items ?? []) {
        if (!item.outdoor || item.dayNo < 1 || item.dayNo > days) continue;
        const date = dateOfDay(startDate, item.dayNo);
        const details = rainyEnough(forecasts[date], threshold);
        if (details) wanted.set(item.id, { date, details });
      }

      const open = await tx.weatherAlert.findMany({
        where: { tripId, resolved: false, reason: 'rain_risk' },
        select: { id: true, planItemId: true, date: true },
      });
      const stillTrue = (alert: (typeof open)[number]) =>
        wanted.get(alert.planItemId)?.date === formatDateOnly(alert.date);
      const toResolve = open.filter((alert) => !stillTrue(alert));
      const covered = new Set(open.filter(stillTrue).map((alert) => alert.planItemId));

      // Resolved first: the database allows one open alert per item and reason.
      await tx.weatherAlert.updateMany({
        where: { id: { in: toResolve.map((alert) => alert.id) } },
        data: { resolved: true, resolvedAt: now() },
      });
      const created = await tx.weatherAlert.createManyAndReturn({
        data: [...wanted]
          .filter(([itemId]) => !covered.has(itemId))
          .map(([itemId, { date, details }]) => ({
            tripId,
            planItemId: itemId,
            date: parseDateOnly(date),
            reason: 'rain_risk' as const,
            details: { ...details },
          })),
        select: { id: true },
      });

      const notices: AlertNotice[] = [
        ...created.map((alert) => ({ tripId, alertId: alert.id, kind: 'created' as const })),
        ...toResolve.map((alert) => ({ tripId, alertId: alert.id, kind: 'resolved' as const })),
      ];
      for (const notice of notices) {
        // Sent when this transaction commits; dropped if it rolls back.
        await tx.$executeRaw`SELECT pg_notify(${ALERT_CHANNEL}, ${JSON.stringify(notice)})`;
      }
      return { kind: 'checked', created: created.length, resolved: toResolve.length };
    });

    // The reports read the same cached forecast, so a plan's rain warnings match its alerts.
    if (outcome.kind === 'checked') await plans.revalidateTrip(tripId);
    return outcome;
  }

  const result: ForecastCheckResult = {
    tripsChecked: 0,
    tripsSkipped: 0,
    alertsCreated: 0,
    alertsResolved: 0,
  };
  // One trip at a time: the weather client queues its requests anyway (P3).
  for (const { id } of trips) {
    const outcome = await checkTrip(id);
    if (outcome.kind === 'checked') {
      result.tripsChecked += 1;
      result.alertsCreated += outcome.created;
      result.alertsResolved += outcome.resolved;
    } else if (outcome.why === 'weather_unavailable') {
      result.tripsSkipped += 1;
      logger.warn('forecast check skipped a trip: no forecast', { tripId: id });
    } else {
      // Changed or deleted while being checked: the next run sees it as it is then.
      logger.info('forecast check skipped a trip', { tripId: id, why: outcome.why });
    }
  }
  return result;
}

interface RainDetails {
  precipitationProbabilityPct: number;
  precipitationSumMm: number | null;
}

/** The forecast values behind an alert, or null when the day is not likely to be rainy. */
function rainyEnough(fact: ForecastFact | undefined, threshold: number): RainDetails | null {
  if (fact?.status !== 'available') return null;
  const probability = fact.forecast.precipitationProbabilityMax;
  if (probability === null || probability < threshold) return null;
  return {
    precipitationProbabilityPct: probability,
    precipitationSumMm: fact.forecast.precipitationSumMm,
  };
}
