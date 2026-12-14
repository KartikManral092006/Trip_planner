import type {
  DayForecast,
  Plan,
  PlanIssue,
  PlanItem,
  PlanStatus,
  PlanSummary,
} from '../api/plans.ts';
import type { Trip } from '../api/trips.ts';
import { formatMinutes } from '../lib/duration.ts';
import { tripLengthDays } from '../lib/tripDates.ts';

/*
 * How the Plan tab reads a plan: which version to show, every day of the trip, where each
 * finding of the validator belongs, and travel and weather in words.
 */

export const PLAN_STATUS_LABELS: Record<PlanStatus, string> = {
  draft: 'Draft',
  proposed: 'Proposed',
  accepted: 'Accepted',
  superseded: 'Replaced',
};

/**
 * The version asked for in the address (?version=3) when it exists; otherwise the accepted
 * plan, and failing that the newest version. `plans` is newest first, as the API sends it.
 */
export function chooseVersion(
  plans: readonly PlanSummary[],
  requested: string | null,
): PlanSummary | null {
  if (requested !== null && /^\d+$/.test(requested)) {
    const asked = plans.find((plan) => plan.versionNo === Number(requested));
    if (asked) return asked;
  }
  return plans.find((plan) => plan.status === 'accepted') ?? plans[0] ?? null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function dateOfDay(startDate: string, dayNo: number): string {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  return new Date(start + (dayNo - 1) * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Every day of the trip in order, with the plan's items for it. The API lists only days
 * that have items; a day outside the trip (an error) is kept so its items still show.
 */
export function planDays(
  trip: Pick<Trip, 'startDate' | 'endDate'>,
  plan: Pick<Plan, 'days'>,
): { dayNo: number; date: string; items: PlanItem[] }[] {
  const byNo = new Map(plan.days.map((day) => [day.dayNo, day]));
  const tripDays = tripLengthDays(trip.startDate, trip.endDate);
  const numbers = new Set([
    ...Array.from({ length: tripDays }, (_, index) => index + 1),
    ...byNo.keys(),
  ]);
  return [...numbers]
    .sort((a, b) => a - b)
    .map(
      (dayNo) => byNo.get(dayNo) ?? { dayNo, date: dateOfDay(trip.startDate, dayNo), items: [] },
    );
}

/** What a finding says about one item, in a few words. */
const ITEM_RULES: Record<string, string> = {
  place_too_far: 'Too far from the destination',
  ends_before_start: 'Ends before it starts',
  time_overlap: 'Overlaps another item',
  not_enough_travel_time: 'Not enough time for the travel',
  duplicate_place: 'Planned more than once',
};

/** Findings about a whole day, shown with that day. */
const DAY_RULES = new Set([
  'day_too_long',
  'day_outside_trip',
  'rain_risk',
  'forecast_not_available',
]);

export type IssueKind = 'error' | 'warning';

/** For each item, the short labels of the findings that name it. */
export function itemMarkers(
  plan: Pick<Plan, 'validation'>,
): Map<string, { kind: IssueKind; label: string }[]> {
  const markers = new Map<string, { kind: IssueKind; label: string }[]>();
  const add = (issues: PlanIssue[], kind: IssueKind) => {
    for (const issue of issues) {
      const label = ITEM_RULES[issue.rule];
      if (label === undefined) continue;
      for (const itemId of issue.itemIds ?? []) {
        const list = markers.get(itemId) ?? [];
        if (!list.some((marker) => marker.label === label)) list.push({ kind, label });
        markers.set(itemId, list);
      }
    }
  };
  add(plan.validation.errors, 'error');
  add(plan.validation.warnings, 'warning');
  return markers;
}

/** For each day, the findings about the whole day. */
export function dayIssues(
  plan: Pick<Plan, 'validation'>,
): Map<number, { kind: IssueKind; message: string }[]> {
  const byDay = new Map<number, { kind: IssueKind; message: string }[]>();
  const add = (issues: PlanIssue[], kind: IssueKind) => {
    for (const issue of issues) {
      if (!DAY_RULES.has(issue.rule) || issue.dayNo === undefined) continue;
      byDay.set(issue.dayNo, [...(byDay.get(issue.dayNo) ?? []), { kind, message: issue.message }]);
    }
  };
  add(plan.validation.errors, 'error');
  add(plan.validation.warnings, 'warning');
  return byDay;
}

/**
 * Travel to an item. Every travel time is an estimate (PLAN.md section 13); one the
 * routing service could not give is a straight-line guess, and says so.
 */
export function describeLeg(leg: NonNullable<PlanItem['travelFromPrevious']>): string {
  const minutes = Math.round(leg.durationS / 60);
  // A hop shorter than half a minute (or two items at one place) is not rounded up to 1 min.
  const duration = minutes === 0 ? 'under 1 min' : formatMinutes(minutes);
  const by = leg.profile === 'walking' ? 'on foot' : 'by car';
  const km = (leg.distanceM / 1000).toFixed(1);
  const time = `${duration} ${by}, ${km} km`;
  return leg.estimated
    ? `Straight-line guess: ${time} (the routing service was unavailable)`
    : `Estimated ${time}`;
}

const DAY_HEADING = new Intl.DateTimeFormat('en-IN', {
  weekday: 'long',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

const SHORT_DATE = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** "Day 2, Friday 18 Dec". */
export function dayHeading(dayNo: number, date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  return `Day ${dayNo}, ${DAY_HEADING.format(day).replace(',', '')}`;
}

/** The day's weather in a line, or null when there is nothing to say (a past day). */
export function describeWeather(day: DayForecast | undefined): string | null {
  if (day === undefined) return null;
  switch (day.status) {
    case 'available': {
      const parts: string[] = [];
      if (day.maxTemperatureC !== null) parts.push(`up to ${Math.round(day.maxTemperatureC)}°C`);
      if (day.rainChancePct !== null)
        parts.push(`${Math.round(day.rainChancePct)}% chance of rain`);
      if (parts.length === 0) return 'Forecast has no values for this day.';
      const text = parts.join(', ');
      return `Forecast: ${text}.`;
    }
    case 'not_available_yet':
      return `No forecast yet: forecasts currently reach ${SHORT_DATE.format(new Date(`${day.lastForecastDate}T00:00:00Z`))}.`;
    case 'unavailable':
      return 'Weather unavailable right now.';
    case 'past':
      return null;
  }
}
