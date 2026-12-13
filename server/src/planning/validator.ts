import { addDays, formatDateOnly, parseDateOnly, tripLengthDays } from '../domain/dates.ts';
import { distanceKm, type LatLon } from '../domain/geo.ts';
import type { BudgetCategory, Pace } from '../generated/prisma/enums.ts';
import type { TravelProfile } from '../providers/routing.ts';
import type { ForecastLookup } from '../providers/weather.ts';
import { computeTotals, type PlanTotals } from './budget.ts';
import { formatClockTime, formatDuration } from './clock.ts';
import { VALIDATION_SETTINGS, type ValidationSettings } from './settings.ts';

/*
 * The plan validator (PLAN.md section 8). Pure: it takes a plan and the facts about it
 * (travel times, forecasts, budgets) and returns errors, warnings and totals. No I/O, so
 * every rule is tested with plain tables (tests/unit/validator.test.ts).
 *
 * Errors block proposing or accepting a plan; warnings are shown but do not block.
 *
 * Messages name items as "day 2, item 3", never by place name: place names are untrusted
 * map data, and these reports are shown to the agent in Phase 4 (PLAN.md section 9).
 */

export interface ValidatorItem {
  id: string;
  dayNo: number;
  position: number;
  placeId: string;
  lat: number;
  lon: number;
  /** Minutes after midnight, local time. */
  startMin: number;
  endMin: number;
  outdoor: boolean;
  /** Per person, entered by a user; null when unknown. */
  costPerPerson: string | null;
}

/** Travel from one item to the next item of the same day. */
export interface ValidatorLeg {
  fromItemId: string;
  toItemId: string;
  profile: TravelProfile;
  durationS: number;
  distanceM: number;
  estimated: boolean;
}

/** A forecast lookup, or `unavailable` when the weather service failed. */
export type ForecastFact = ForecastLookup | { status: 'unavailable' };

export interface ValidationFacts {
  trip: { startDate: string; endDate: string; destination: LatLon; currency: string };
  members: readonly { userId: string; budgetPerPerson: string | null; pace: Pace }[];
  categoryBudgets: Partial<Record<BudgetCategory, string>>;
  legs: readonly ValidatorLeg[];
  /** By date (YYYY-MM-DD), for the dates in `datesNeedingForecast`. A missing date counts as unavailable. */
  forecasts: Readonly<Record<string, ForecastFact>>;
}

/** Error codes, in the order of PLAN.md section 8 (rule 2 has two: end, overlap). */
export const ERROR_RULES = [
  'place_too_far',
  'ends_before_start',
  'time_overlap',
  'day_outside_trip',
  'not_enough_travel_time',
  'day_too_long',
  'over_budget',
  'duplicate_place',
] as const;
export type ErrorRule = (typeof ERROR_RULES)[number];

export const WARNING_RULES = [
  'rain_risk',
  'unknown_cost',
  'estimated_travel_time',
  'forecast_not_available',
  'missing_member_budget',
] as const;
export type WarningRule = (typeof WARNING_RULES)[number];

export interface Issue<Rule extends string = ErrorRule | WarningRule> {
  /** Stable code, so the evaluation can count which rules fail (PLAN.md section 12). */
  rule: Rule;
  message: string;
  dayNo?: number;
  itemIds?: string[];
  details?: Record<string, string | number | boolean | null | string[]>;
}

export interface ValidationReport {
  errors: Issue<ErrorRule>[];
  warnings: Issue<WarningRule>[];
  totals: PlanTotals;
}

const itemLabel = (item: ValidatorItem) => `day ${item.dayNo}, item ${item.position}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Items grouped by day (ascending), each day in position order. */
function groupByDay(items: readonly ValidatorItem[]): Map<number, ValidatorItem[]> {
  const days = new Map<number, ValidatorItem[]>();
  const sorted = [...items].sort((a, b) => a.dayNo - b.dayNo || a.position - b.position);
  for (const item of sorted) days.set(item.dayNo, [...(days.get(item.dayNo) ?? []), item]);
  return days;
}

/** Consecutive items of each day, with the leg between them. */
function consecutive(
  days: Map<number, ValidatorItem[]>,
  legs: readonly ValidatorLeg[],
): { from: ValidatorItem; to: ValidatorItem; leg: ValidatorLeg }[] {
  const byFrom = new Map(legs.map((leg) => [leg.fromItemId, leg]));
  return [...days.values()].flatMap((dayItems) =>
    dayItems.slice(1).map((to, index) => {
      const from = dayItems[index];
      const leg = from && byFrom.get(from.id);
      // Every stored plan has a leg between consecutive items (planService builds them).
      if (!from || !leg || leg.toItemId !== to.id) {
        throw new Error(`No travel leg from ${from?.id ?? '?'} to ${to.id}`);
      }
      return { from, to, leg };
    }),
  );
}

/** The trip date of a day number; day 1 is the start date. */
export function dateOfDay(startDate: string, dayNo: number): string {
  return formatDateOnly(addDays(parseDateOnly(startDate), dayNo - 1));
}

const tripDaysOf = (trip: { startDate: string; endDate: string }) =>
  tripLengthDays(parseDateOnly(trip.startDate), parseDateOnly(trip.endDate));

/** The dates whose forecast the validator needs: days inside the trip with an outdoor item. */
export function datesNeedingForecast(
  items: readonly Pick<ValidatorItem, 'dayNo' | 'outdoor'>[],
  trip: { startDate: string; endDate: string },
): string[] {
  const tripDays = tripDaysOf(trip);
  const days = new Set(
    items
      .filter((item) => item.outdoor && item.dayNo >= 1 && item.dayNo <= tripDays)
      .map((item) => item.dayNo),
  );
  return [...days].sort((a, b) => a - b).map((dayNo) => dateOfDay(trip.startDate, dayNo));
}

// --- Errors (PLAN.md section 8, rules 1 to 7) -------------------------------------------

/** Rule 1. Exactly the limit is allowed. */
function checkDistance(
  items: readonly ValidatorItem[],
  destination: LatLon,
  settings: ValidationSettings,
): Issue<ErrorRule>[] {
  return items.flatMap((item) => {
    const km = distanceKm(destination, item);
    if (km <= settings.maxDistanceKm) return [];
    return [
      {
        rule: 'place_too_far',
        message: `${itemLabel(item)} is ${km.toFixed(1)} km from the destination centre; the limit is ${settings.maxDistanceKm} km.`,
        dayNo: item.dayNo,
        itemIds: [item.id],
        details: { distanceKm: Math.round(km * 10) / 10, maxKm: settings.maxDistanceKm },
      },
    ];
  });
}

/** Rule 2. An item must end after it starts (a zero-length item is an error, D41). */
function checkEndsAfterStart(days: Map<number, ValidatorItem[]>): Issue<ErrorRule>[] {
  return [...days.values()].flat().flatMap((item) =>
    item.endMin > item.startMin
      ? []
      : [
          {
            rule: 'ends_before_start' as const,
            message: `${itemLabel(item)} ends at ${formatClockTime(item.endMin)}, not after its start at ${formatClockTime(item.startMin)}.`,
            dayNo: item.dayNo,
            itemIds: [item.id],
          },
        ],
  );
}

const overlaps = (a: ValidatorItem, b: ValidatorItem) =>
  a.startMin < b.endMin && b.startMin < a.endMin;

/** Rule 2. Items that merely touch (one ends 10:00, the next starts 10:00) do not overlap. */
function checkOverlaps(days: Map<number, ValidatorItem[]>): Issue<ErrorRule>[] {
  const issues: Issue<ErrorRule>[] = [];
  for (const dayItems of days.values()) {
    // Items that do not end after they start are already reported above.
    const valid = dayItems.filter((item) => item.endMin > item.startMin);
    valid.forEach((a, i) => {
      for (const b of valid.slice(i + 1)) {
        if (!overlaps(a, b)) continue;
        issues.push({
          rule: 'time_overlap',
          message: `Day ${a.dayNo}: items ${a.position} and ${b.position} overlap in time.`,
          dayNo: a.dayNo,
          itemIds: [a.id, b.id],
        });
      }
    });
  }
  return issues;
}

/** Rule 3. */
function checkDaysInTrip(days: Map<number, ValidatorItem[]>, tripDays: number): Issue<ErrorRule>[] {
  return [...days.entries()].flatMap(([dayNo, dayItems]) =>
    dayNo >= 1 && dayNo <= tripDays
      ? []
      : [
          {
            rule: 'day_outside_trip' as const,
            message: `Day ${dayNo} is outside the trip, which has ${plural(tripDays, 'day')}.`,
            dayNo,
            itemIds: dayItems.map((item) => item.id),
            details: { tripDays },
          },
        ],
  );
}

/** Rule 4. A gap of exactly travel time plus the buffer is enough. */
function checkTravelGaps(
  pairs: ReturnType<typeof consecutive>,
  settings: ValidationSettings,
): Issue<ErrorRule>[] {
  return pairs.flatMap(({ from, to, leg }) => {
    // Overlapping items are already reported; do not report the same pair twice.
    if (from.endMin > from.startMin && to.endMin > to.startMin && overlaps(from, to)) return [];
    const gapMin = to.startMin - from.endMin;
    const requiredS = leg.durationS + settings.travelBufferMin * 60;
    if (gapMin * 60 >= requiredS) return [];

    const travel = `travel by ${leg.profile === 'walking' ? 'walking' : 'car'} takes ${formatDuration(leg.durationS)} plus a ${settings.travelBufferMin} min buffer`;
    const message =
      gapMin < 0
        ? `Day ${to.dayNo}: item ${to.position} starts before item ${from.position} ends; items must be in time order, and ${travel}.`
        : `Day ${to.dayNo}: item ${to.position} starts ${gapMin} min after item ${from.position} ends, but ${travel}.`;
    return [
      {
        rule: 'not_enough_travel_time' as const,
        message,
        dayNo: to.dayNo,
        itemIds: [from.id, to.id],
        details: {
          gapMin,
          travelS: leg.durationS,
          bufferMin: settings.travelBufferMin,
          estimated: leg.estimated,
        },
      },
    ];
  });
}

/**
 * Rule 5. Active time is the items' durations plus the travel between them; free gaps
 * such as a lunch break are rest (D37). The limit comes from the most relaxed member's
 * pace. Exactly the limit is allowed.
 */
function checkPace(
  days: Map<number, ValidatorItem[]>,
  pairs: ReturnType<typeof consecutive>,
  members: ValidationFacts['members'],
  settings: ValidationSettings,
): Issue<ErrorRule>[] {
  const group = groupPace(members, settings);
  if (group === null) return [];
  const { pace, limitH } = group;

  return [...days.entries()].flatMap(([dayNo, dayItems]) => {
    const itemsS = dayItems.reduce(
      (s, item) => s + Math.max(0, item.endMin - item.startMin) * 60,
      0,
    );
    const travelS = pairs
      .filter(({ to }) => to.dayNo === dayNo)
      .reduce((s, { leg }) => s + leg.durationS, 0);
    const activeS = itemsS + travelS;
    if (activeS <= limitH * 3600) return [];
    return [
      {
        rule: 'day_too_long' as const,
        message: `Day ${dayNo} has ${formatDuration(activeS)} of activities and travel; the group's limit is ${limitH} h (the most relaxed member's pace is "${pace}").`,
        dayNo,
        itemIds: dayItems.map((item) => item.id),
        details: { activeS, itemsS, travelS, limitHours: limitH, pace },
      },
    ];
  });
}

/**
 * The group's pace: the most relaxed member's, and its daily limit in hours. Null for a
 * group with no members. The agent's trip context shows the same limit (Phase 4).
 */
export function groupPace(
  members: readonly { pace: Pace }[],
  settings: ValidationSettings = VALIDATION_SETTINGS,
): { pace: Pace; limitH: number } | null {
  if (members.length === 0) return null;
  const slowest = members.reduce((a, b) =>
    settings.paceLimitHours[b.pace] < settings.paceLimitHours[a.pace] ? b : a,
  );
  return { pace: slowest.pace, limitH: settings.paceLimitHours[slowest.pace] };
}

/** Rule 6. */
function checkBudget(totals: PlanTotals): Issue<ErrorRule>[] {
  if (totals.withinBudget !== false || totals.lowestMemberBudget === null) return [];
  const total = `${totals.isLowerBound ? 'at least ' : ''}${totals.totalPerPerson} ${totals.currency}`;
  return [
    {
      rule: 'over_budget',
      message: `The cost per person is ${total}, more than the lowest member budget of ${totals.lowestMemberBudget} ${totals.currency}.`,
      details: {
        totalPerPerson: totals.totalPerPerson,
        lowestMemberBudget: totals.lowestMemberBudget,
        isLowerBound: totals.isLowerBound,
      },
    },
  ];
}

/** Rule 7, across the whole plan. */
function checkDuplicates(days: Map<number, ValidatorItem[]>): Issue<ErrorRule>[] {
  const byPlace = new Map<string, ValidatorItem[]>();
  for (const item of [...days.values()].flat()) {
    byPlace.set(item.placeId, [...(byPlace.get(item.placeId) ?? []), item]);
  }
  return [...byPlace.values()].flatMap((same) =>
    same.length < 2
      ? []
      : [
          {
            rule: 'duplicate_place' as const,
            message: `The same place appears ${same.length} times: ${same.map(itemLabel).join('; ')}.`,
            itemIds: same.map((item) => item.id),
          },
        ],
  );
}

// --- Warnings (PLAN.md section 8, warnings 1 to 5) --------------------------------------

/** Warnings 1 and 4, per day with outdoor items. */
function checkWeather(
  days: Map<number, ValidatorItem[]>,
  facts: ValidationFacts,
  tripDays: number,
  settings: ValidationSettings,
): Issue<WarningRule>[] {
  const issues: Issue<WarningRule>[] = [];
  for (const [dayNo, dayItems] of days) {
    const outdoor = dayItems.filter((item) => item.outdoor);
    if (outdoor.length === 0 || dayNo < 1 || dayNo > tripDays) continue;
    const date = dateOfDay(facts.trip.startDate, dayNo);
    const itemIds = outdoor.map((item) => item.id);
    const fact = facts.forecasts[date] ?? { status: 'unavailable' };

    // A day that has already passed needs no forecast.
    if (fact.status === 'past') continue;
    const probability =
      fact.status === 'available' ? fact.forecast.precipitationProbabilityMax : null;
    if (probability !== null) {
      if (probability >= settings.rainProbabilityPct) {
        issues.push({
          rule: 'rain_risk',
          message: `Day ${dayNo} (${date}): ${probability}% chance of rain, and ${plural(outdoor.length, 'outdoor item')} ${outdoor.length === 1 ? 'is' : 'are'} planned.`,
          dayNo,
          itemIds,
          details: { date, precipitationProbabilityPct: probability },
        });
      }
      continue;
    }

    const [reason, why] =
      fact.status === 'not_available_yet'
        ? ['beyond_horizon', `the forecast only reaches ${fact.lastForecastDate}`]
        : fact.status === 'available'
          ? ['no_value', 'the forecast has no rain probability for that day']
          : ['service_unavailable', 'the weather service could not be reached'];
    issues.push({
      rule: 'forecast_not_available',
      message: `Day ${dayNo} (${date}) has outdoor items but no forecast yet: ${why}.`,
      dayNo,
      itemIds,
      details: { date, reason },
    });
  }
  return issues;
}

/** Warning 2. */
function checkUnknownCosts(items: readonly ValidatorItem[]): Issue<WarningRule>[] {
  const unknown = items.filter((item) => item.costPerPerson === null);
  if (unknown.length === 0) return [];
  return [
    {
      rule: 'unknown_cost',
      message: `${plural(unknown.length, 'item')} ${unknown.length === 1 ? 'has' : 'have'} no cost yet, so the total per person is a lower bound.`,
      itemIds: unknown.map((item) => item.id),
    },
  ];
}

/** Warning 3. */
function checkEstimatedLegs(legs: readonly ValidatorLeg[]): Issue<WarningRule>[] {
  const estimated = legs.filter((leg) => leg.estimated);
  if (estimated.length === 0) return [];
  return [
    {
      rule: 'estimated_travel_time',
      message: `${plural(estimated.length, 'travel time')} ${estimated.length === 1 ? 'is a straight-line estimate' : 'are straight-line estimates'}, because the routing service was unavailable.`,
      // The item each estimated leg arrives at.
      itemIds: estimated.map((leg) => leg.toItemId),
    },
  ];
}

/** Warning 5. */
function checkMemberBudgets(members: ValidationFacts['members']): Issue<WarningRule>[] {
  const missing = members.filter((member) => member.budgetPerPerson === null);
  if (missing.length === 0) return [];
  const nobody = missing.length === members.length;
  return [
    {
      rule: 'missing_member_budget',
      message: `${plural(missing.length, 'member')} ${missing.length === 1 ? 'has' : 'have'} not entered a budget${nobody ? ', so the budget cannot be checked' : ''}.`,
      details: { userIds: missing.map((member) => member.userId) },
    },
  ];
}

export function validatePlan(
  items: readonly ValidatorItem[],
  facts: ValidationFacts,
  settings: ValidationSettings = VALIDATION_SETTINGS,
): ValidationReport {
  const tripDays = tripDaysOf(facts.trip);
  const days = groupByDay(items);
  const pairs = consecutive(days, facts.legs);
  const totals = computeTotals({
    currency: facts.trip.currency,
    tripDays,
    categoryBudgets: facts.categoryBudgets,
    itemCosts: items.map((item) => item.costPerPerson),
    memberBudgets: facts.members.map((member) => member.budgetPerPerson),
  });

  return {
    errors: [
      ...checkDistance([...days.values()].flat(), facts.trip.destination, settings),
      ...checkEndsAfterStart(days),
      ...checkOverlaps(days),
      ...checkDaysInTrip(days, tripDays),
      ...checkTravelGaps(pairs, settings),
      ...checkPace(days, pairs, facts.members, settings),
      ...checkBudget(totals),
      ...checkDuplicates(days),
    ],
    warnings: [
      ...checkWeather(days, facts, tripDays, settings),
      ...checkUnknownCosts([...days.values()].flat()),
      ...checkEstimatedLegs(facts.legs),
      ...checkMemberBudgets(facts.members),
    ],
    totals,
  };
}
