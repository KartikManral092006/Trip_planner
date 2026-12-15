import type { PrismaClient } from '../db.ts';
import { formatDateOnly, parseDateOnly, tripLengthDays } from '../domain/dates.ts';
import { formatMoney } from '../domain/money.ts';
import { noEvents, type EventBus } from '../events/bus.ts';
import type { PlanStatus } from '../generated/prisma/enums.ts';
import { AppError } from '../http/errors.ts';
import { formatClockTime, parseClockTime } from '../planning/clock.ts';
import type { DraftPlan } from '../planning/draftPlan.ts';
import { computeLegs, type LegStop } from '../planning/legs.ts';
import { storedReportSchema, toStoredReport, type StoredReport } from '../planning/report.ts';
import {
  dateOfDay,
  datesNeedingForecast,
  validatePlan,
  type ForecastFact,
  type ValidationFacts,
  type ValidatorItem,
} from '../planning/validator.ts';
import type { RoutingProvider, TravelProfile } from '../providers/routing.ts';
import type { WeatherProvider } from '../providers/weather.ts';
import { fetchForecasts } from './forecastService.ts';

/*
 * Plans: versioned drafts, item edits and acceptance (PLAN.md sections 5, 7, 8, 11).
 *
 * Every change re-runs the validator and stores its report with the plan. Network calls
 * (routing, weather) happen before a transaction starts, so no database lock is held
 * while waiting on another service.
 */

export interface PlanItemView {
  id: string;
  position: number;
  place: {
    id: string;
    name: string;
    localName: string | null;
    category: string;
    lat: number;
    lon: number;
    address: string;
  };
  start: string;
  end: string;
  outdoor: boolean;
  /** An estimate entered by a member; null when nobody has. */
  costPerPerson: string | null;
  costSource: 'user' | null;
  notes: string | null;
  /** Travel from the previous item of the day; null for the day's first item. */
  travelFromPrevious: {
    profile: TravelProfile;
    durationS: number;
    distanceM: number;
    estimated: boolean;
  } | null;
}

export interface PlanView {
  id: string;
  tripId: string;
  versionNo: number;
  status: PlanStatus;
  createdAt: string;
  validation: StoredReport;
  days: { dayNo: number; date: string; items: PlanItemView[] }[];
}

/**
 * Whether a trip needs a re-plan (D76): worked out from the accepted plan's stored report
 * and the open weather alerts on its items, never stored.
 */
export interface ReplanStatus {
  needed: boolean;
  /** The accepted plan's version; null when no plan is accepted. */
  acceptedVersionNo: number | null;
  /** Errors in the accepted plan's latest check. */
  planErrors: number;
  /** Open weather alerts on the accepted plan's items. */
  weatherAlerts: number;
}

export const NO_REPLAN: ReplanStatus = {
  needed: false,
  acceptedVersionNo: null,
  planErrors: 0,
  weatherAlerts: 0,
};

export interface PlanSummary {
  id: string;
  versionNo: number;
  status: PlanStatus;
  createdAt: string;
  validatedAt: string;
  errorCount: number;
  warningCount: number;
}

/** A transaction client, or the plain client: both can read what validation needs. */
type Db = Pick<PrismaClient, 'trip' | 'plan'>;

const ACCEPTABLE: readonly PlanStatus[] = ['draft', 'proposed'];

const planNotAcceptable = (status: PlanStatus) =>
  new AppError(
    409,
    'PLAN_NOT_ACCEPTABLE',
    status === 'accepted'
      ? 'This plan is already the accepted plan.'
      : 'This plan version has been replaced and can no longer be accepted.',
  );

const planReadOnly = () =>
  new AppError(
    409,
    'PLAN_READ_ONLY',
    'This plan version has been replaced by a newer accepted plan and can no longer be edited.',
  );

export function createPlanService(deps: {
  prisma: PrismaClient;
  routing: RoutingProvider;
  weather: WeatherProvider;
  /** Tells the trip's open pages about new and accepted plans. */
  events?: Pick<EventBus, 'publish'>;
  now?: () => Date;
}) {
  const { prisma, routing, weather } = deps;
  const events = deps.events ?? noEvents;
  const now = deps.now ?? (() => new Date());

  /** The trip-level facts: dates, destination, members' budgets and paces, category budgets. */
  async function tripFacts(
    db: Db,
    tripId: string,
  ): Promise<Omit<ValidationFacts, 'legs' | 'forecasts'>> {
    const trip = await db.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { members: true, categoryBudgets: true },
    });
    return {
      trip: {
        startDate: formatDateOnly(trip.startDate),
        endDate: formatDateOnly(trip.endDate),
        destination: { lat: trip.destLat, lon: trip.destLon },
        currency: trip.currency,
      },
      // Sorted, so the report lists members in a stable order.
      members: [...trip.members]
        .sort((a, b) => a.userId.localeCompare(b.userId))
        .map((member) => ({
          userId: member.userId,
          budgetPerPerson: formatMoney(member.budgetPerPerson),
          pace: member.pace,
        })),
      categoryBudgets: Object.fromEntries(
        trip.categoryBudgets.map((row) => [row.category, row.amountPerPersonPerDay.toFixed(2)]),
      ),
    };
  }

  /**
   * One lookup per date, one at a time: the weather client caches all 16 forecast days
   * from its first request, so the later dates are cache hits. After a failure the
   * remaining dates are marked unavailable without asking again.
   */
  /** The forecasts a stored plan's validation needs, fetched outside any transaction. */
  async function forecastsForPlan(planId: string) {
    const plan = await prisma.plan.findUniqueOrThrow({
      where: { id: planId },
      select: { tripId: true, items: { select: { dayNo: true, outdoor: true } } },
    });
    const { trip } = await tripFacts(prisma, plan.tripId);
    return fetchForecasts(weather, trip.destination, datesNeedingForecast(plan.items, trip));
  }

  /** Validates a stored plan against the current trip facts. */
  async function validateStored(db: Db, planId: string, forecasts: Record<string, ForecastFact>) {
    const plan = await db.plan.findUniqueOrThrow({
      where: { id: planId },
      include: { items: { include: { place: true } }, legs: true },
    });
    const items: ValidatorItem[] = plan.items.map((item) => ({
      id: item.id,
      dayNo: item.dayNo,
      position: item.position,
      placeId: item.placeId,
      lat: item.place.lat,
      lon: item.place.lon,
      startMin: item.startMin,
      endMin: item.endMin,
      outdoor: item.outdoor,
      costPerPerson: formatMoney(item.estCostPerPerson),
    }));
    return validatePlan(items, {
      ...(await tripFacts(db, plan.tripId)),
      legs: plan.legs,
      forecasts,
    });
  }

  /**
   * Saves a new draft version (PLAN.md section 9, save_draft_plan): checks the place IDs,
   * looks up travel legs and forecasts, then stores the plan with its validation report.
   * A plan with validation errors is saved too: the report says what to fix.
   */
  async function createDraftPlan(
    tripId: string,
    draft: DraftPlan,
    options: { createdByRunId?: string } = {},
  ): Promise<PlanView> {
    const facts = await tripFacts(prisma, tripId);

    const placeIds = [
      ...new Set(draft.days.flatMap((day) => day.items.map((item) => item.placeId))),
    ];
    const places = await prisma.place.findMany({ where: { id: { in: placeIds } } });
    const known = new Map(places.map((place) => [place.id, place]));
    const unknown = placeIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      // The foreign key would refuse them too; this answer says which ones.
      throw new AppError(
        422,
        'UNKNOWN_PLACE',
        'Some place IDs do not belong to any known place. Search for places first.',
        { placeIds: unknown },
      );
    }

    const stops = draft.days.flatMap((day) =>
      day.items.map((item, index) => {
        const place = known.get(item.placeId);
        if (!place) throw new Error('unreachable: every place ID was checked above');
        return {
          key: `${day.dayNo}:${index + 1}`,
          dayNo: day.dayNo,
          position: index + 1,
          place: { placeId: place.id, lat: place.lat, lon: place.lon },
          travelFromPrevious: item.travelFromPrevious,
          item,
        } satisfies LegStop & { item: unknown };
      }),
    );
    const legs = await computeLegs(stops, routing);
    const forecasts = await fetchForecasts(
      weather,
      facts.trip.destination,
      datesNeedingForecast(
        stops.map((stop) => ({ dayNo: stop.dayNo, outdoor: stop.item.outdoor })),
        facts.trip,
      ),
    );

    const planId = await prisma.$transaction(async (tx) => {
      // Serialises version numbers per trip: two drafts at once get versions n and n + 1.
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId}::uuid FOR UPDATE`;
      const latest = await tx.plan.findFirst({
        where: { tripId },
        orderBy: { versionNo: 'desc' },
        select: { versionNo: true },
      });
      // The report needs the items' IDs, so it is written once they exist (same transaction).
      const plan = await tx.plan.create({
        data: {
          tripId,
          versionNo: (latest?.versionNo ?? 0) + 1,
          validation: {},
          createdByRunId: options.createdByRunId ?? null,
        },
      });
      const items = await tx.planItem.createManyAndReturn({
        data: stops.map((stop) => ({
          planId: plan.id,
          dayNo: stop.dayNo,
          position: stop.position,
          placeId: stop.place.placeId,
          startMin: parseClockTime(stop.item.start),
          endMin: parseClockTime(stop.item.end),
          outdoor: stop.item.outdoor,
          notes: stop.item.notes ?? null,
        })),
        select: { id: true, dayNo: true, position: true },
      });
      const idOf = new Map(items.map((item) => [`${item.dayNo}:${item.position}`, item.id]));
      const id = (key: string) => {
        const found = idOf.get(key);
        if (!found) throw new Error(`No item was created for ${key}`);
        return found;
      };
      await tx.planLeg.createMany({
        data: legs.map((leg) => ({
          planId: plan.id,
          fromItemId: id(leg.fromKey),
          toItemId: id(leg.toKey),
          profile: leg.profile,
          durationS: leg.durationS,
          distanceM: leg.distanceM,
          estimated: leg.estimated,
        })),
      });
      const report = await validateStored(tx, plan.id, forecasts);
      await tx.plan.update({
        where: { id: plan.id },
        data: { validation: toStoredReport(report, now()) },
      });
      return plan.id;
    });
    const view = await getPlan(planId);
    events.publish(tripId, {
      type: 'plan.created',
      data: { planId, versionNo: view.versionNo, runId: options.createdByRunId ?? null },
    });
    return view;
  }

  async function listPlans(tripId: string): Promise<PlanSummary[]> {
    const plans = await prisma.plan.findMany({
      where: { tripId },
      orderBy: { versionNo: 'desc' },
    });
    return plans.map((plan) => {
      const report = storedReportSchema.parse(plan.validation);
      return {
        id: plan.id,
        versionNo: plan.versionNo,
        status: plan.status,
        createdAt: plan.createdAt.toISOString(),
        validatedAt: report.validatedAt,
        errorCount: report.errors.length,
        warningCount: report.warnings.length,
      };
    });
  }

  async function getPlan(planId: string): Promise<PlanView> {
    const plan = await prisma.plan.findUniqueOrThrow({
      where: { id: planId },
      include: {
        trip: { select: { startDate: true } },
        items: {
          include: { place: true, legTo: true },
          orderBy: [{ dayNo: 'asc' }, { position: 'asc' }],
        },
      },
    });
    const startDate = formatDateOnly(plan.trip.startDate);
    const days = new Map<number, PlanItemView[]>();
    for (const item of plan.items) {
      const { place, legTo } = item;
      days.set(item.dayNo, [
        ...(days.get(item.dayNo) ?? []),
        {
          id: item.id,
          position: item.position,
          place: {
            id: place.id,
            name: place.name,
            localName: place.localName,
            category: place.category,
            lat: place.lat,
            lon: place.lon,
            address: place.address,
          },
          start: formatClockTime(item.startMin),
          end: formatClockTime(item.endMin),
          outdoor: item.outdoor,
          costPerPerson: formatMoney(item.estCostPerPerson),
          costSource: item.costSource,
          notes: item.notes,
          travelFromPrevious: legTo && {
            profile: legTo.profile,
            durationS: legTo.durationS,
            distanceM: legTo.distanceM,
            estimated: legTo.estimated,
          },
        },
      ]);
    }
    return {
      id: plan.id,
      tripId: plan.tripId,
      versionNo: plan.versionNo,
      status: plan.status,
      createdAt: plan.createdAt.toISOString(),
      validation: storedReportSchema.parse(plan.validation),
      days: [...days].map(([dayNo, items]) => ({
        dayNo,
        date: dateOfDay(startDate, dayNo),
        items,
      })),
    };
  }

  /**
   * A member edits an item's cost estimate or notes (PATCH /plan-items/:id), then the
   * plan is re-validated. Drafts and the accepted plan can be edited; superseded versions
   * are history (D39).
   */
  async function updateItem(
    itemId: string,
    patch: { costPerPerson?: string | null | undefined; notes?: string | null | undefined },
  ): Promise<PlanView> {
    const { planId } = await prisma.planItem.findUniqueOrThrow({
      where: { id: itemId },
      select: { planId: true },
    });
    const forecasts = await forecastsForPlan(planId);

    await prisma.$transaction(async (tx) => {
      // Serialises edits to one plan, so each stored report includes every earlier edit.
      await tx.$queryRaw`SELECT id FROM plans WHERE id = ${planId}::uuid FOR UPDATE`;
      const plan = await tx.plan.findUniqueOrThrow({ where: { id: planId } });
      if (plan.status === 'superseded') throw planReadOnly();

      await tx.planItem.update({
        where: { id: itemId },
        data: {
          ...(patch.costPerPerson === undefined
            ? {}
            : {
                estCostPerPerson: patch.costPerPerson,
                costSource: patch.costPerPerson === null ? null : 'user',
              }),
          ...(patch.notes === undefined ? {} : { notes: patch.notes }),
        },
      });
      const report = await validateStored(tx, planId, forecasts);
      await tx.plan.update({
        where: { id: planId },
        data: { validation: toStoredReport(report, now()) },
      });
    });
    return getPlan(planId);
  }

  /**
   * The owner accepts a plan (POST /plans/:id/accept). It is re-validated first, because
   * budgets and forecasts may have changed since it was saved; any error refuses it. The
   * previously accepted plan becomes superseded.
   */
  async function acceptPlan(planId: string): Promise<PlanView> {
    const current = await prisma.plan.findUniqueOrThrow({ where: { id: planId } });
    if (!ACCEPTABLE.includes(current.status)) throw planNotAcceptable(current.status);
    const forecasts = await forecastsForPlan(planId);

    const report = await prisma.$transaction(async (tx) => {
      // Serialises acceptance per trip, alongside new versions.
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${current.tripId}::uuid FOR UPDATE`;
      const plan = await tx.plan.findUniqueOrThrow({ where: { id: planId } });
      if (!ACCEPTABLE.includes(plan.status)) throw planNotAcceptable(plan.status);

      const fresh = await validateStored(tx, planId, forecasts);
      await tx.plan.update({
        where: { id: planId },
        data: { validation: toStoredReport(fresh, now()) },
      });
      // The fresh report is kept even when the plan is refused, so the client sees why.
      if (fresh.errors.length > 0) return fresh;

      await tx.plan.updateMany({
        where: { tripId: plan.tripId, status: 'accepted' },
        data: { status: 'superseded' },
      });
      await tx.plan.update({ where: { id: planId }, data: { status: 'accepted' } });
      return fresh;
    });

    if (report.errors.length > 0) {
      throw new AppError(
        409,
        'PLAN_HAS_ERRORS',
        'A plan with validation errors cannot be accepted.',
        {
          errors: report.errors.map(({ rule, message }) => ({ rule, message })),
        },
      );
    }
    const view = await getPlan(planId);
    events.publish(view.tripId, {
      type: 'plan.accepted',
      data: { planId, versionNo: view.versionNo },
    });
    return view;
  }

  /**
   * A fact the validator uses has changed (PLAN.md section 11): the trip's dates or
   * currency, a member's budget or pace, the category budgets, or who is in the trip.
   * Re-checks every plan still in use (draft, proposed, accepted) against the new facts and
   * stores the reports; superseded versions are history (D78). Returns the plans checked.
   *
   * The forecast covers every trip day, so one lookup serves every plan (the weather
   * client caches one answer per place, P3). It is fetched before the transaction; if the
   * dates changed meanwhile, it is fetched again.
   */
  async function revalidateTrip(tripId: string): Promise<{ planIds: string[] }> {
    const inUse = { tripId, status: { not: 'superseded' as const } };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      // No plan, no work: members usually set their preferences before any plan exists.
      if ((await prisma.plan.count({ where: inUse })) === 0) return { planIds: [] };
      const trip = await prisma.trip.findUnique({ where: { id: tripId } });
      if (!trip) return { planIds: [] };
      const startDate = formatDateOnly(trip.startDate);
      const endDate = formatDateOnly(trip.endDate);
      const days = tripLengthDays(parseDateOnly(startDate), parseDateOnly(endDate));
      const forecasts = await fetchForecasts(
        weather,
        { lat: trip.destLat, lon: trip.destLon },
        Array.from({ length: days }, (_, index) => dateOfDay(startDate, index + 1)),
      );

      const planIds = await prisma.$transaction(async (tx) => {
        // The same order as accepting and saving: the trip's row first, then its plans.
        const locked = await tx.$queryRaw<{ start_date: Date; end_date: Date }[]>`
          SELECT start_date, end_date FROM trips WHERE id = ${tripId}::uuid FOR UPDATE`;
        const row = locked[0];
        if (!row) return [];
        if (
          formatDateOnly(row.start_date) !== startDate ||
          formatDateOnly(row.end_date) !== endDate
        ) {
          return null; // The dates changed after the forecast was fetched.
        }
        // Waits for an item edit in progress, so its report is not overwritten with an older one.
        const plans = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM plans
          WHERE trip_id = ${tripId}::uuid AND status <> 'superseded'
          ORDER BY version_no FOR UPDATE`;
        for (const plan of plans) {
          const report = await validateStored(tx, plan.id, forecasts);
          await tx.plan.update({
            where: { id: plan.id },
            data: { validation: toStoredReport(report, now()) },
          });
        }
        return plans.map((plan) => plan.id);
      });
      if (planIds === null) continue;
      if (planIds.length > 0) {
        events.publish(tripId, { type: 'plans.revalidated', data: { planIds } });
      }
      return { planIds };
    }
    throw new Error('The trip dates kept changing while its plans were re-checked.');
  }

  /** The re-plan flag for each trip (D76); trips with no accepted plan get NO_REPLAN. */
  async function replanStatus(tripIds: readonly string[]): Promise<Map<string, ReplanStatus>> {
    const [accepted, alerts] = await Promise.all([
      prisma.plan.findMany({
        where: { tripId: { in: [...tripIds] }, status: 'accepted' },
        select: { tripId: true, versionNo: true, validation: true },
      }),
      prisma.weatherAlert.groupBy({
        by: ['tripId'],
        where: {
          tripId: { in: [...tripIds] },
          resolved: false,
          planItem: { plan: { status: 'accepted' } },
        },
        _count: { _all: true },
      }),
    ]);
    const alertCount = new Map(alerts.map((row) => [row.tripId, row._count._all]));
    const statuses = new Map<string, ReplanStatus>();
    for (const plan of accepted) {
      const planErrors = storedReportSchema.parse(plan.validation).errors.length;
      const weatherAlerts = alertCount.get(plan.tripId) ?? 0;
      statuses.set(plan.tripId, {
        needed: planErrors > 0 || weatherAlerts > 0,
        acceptedVersionNo: plan.versionNo,
        planErrors,
        weatherAlerts,
      });
    }
    return new Map(tripIds.map((id) => [id, statuses.get(id) ?? NO_REPLAN]));
  }

  return {
    createDraftPlan,
    listPlans,
    getPlan,
    updateItem,
    acceptPlan,
    revalidateTrip,
    replanStatus,
  };
}

export type PlanService = ReturnType<typeof createPlanService>;
