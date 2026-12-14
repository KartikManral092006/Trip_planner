import { apiFetch } from './client.ts';

/*
 * The Plan tab's calls (server/src/routes/plans.ts, forecast.ts). Amounts are decimal
 * strings, as everywhere in the API. Place names and addresses come from map data and
 * notes from members: untrusted text, shown as text only.
 */

export type PlanStatus = 'draft' | 'proposed' | 'accepted' | 'superseded';

/** PlanSummary in server/src/services/planService.ts: newest version first. */
export interface PlanSummary {
  id: string;
  versionNo: number;
  status: PlanStatus;
  createdAt: string;
  validatedAt: string;
  errorCount: number;
  warningCount: number;
}

/** One finding of the validator (server/src/planning/validator.ts), written for people. */
export interface PlanIssue {
  rule: string;
  message: string;
  dayNo?: number;
  itemIds?: string[];
  details?: Record<string, unknown>;
}

/** The validator's totals, per person. */
export interface PlanTotals {
  currency: string;
  tripDays: number;
  /** The group's estimated daily spending, times the trip's days. */
  categoriesPerPerson: string;
  /** The costs members entered for items. */
  knownItemCostsPerPerson: string;
  totalPerPerson: string;
  /** True when some item has no cost yet, so the real total may be higher. */
  isLowerBound: boolean;
  lowestMemberBudget: string | null;
  /** Null when no member has entered a budget. */
  withinBudget: boolean | null;
}

export interface PlanItem {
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
  /** "HH:MM", local time at the destination. */
  start: string;
  end: string;
  outdoor: boolean;
  /** A member's estimate per person; null when nobody entered one. */
  costPerPerson: string | null;
  costSource: 'user' | null;
  notes: string | null;
  /** From the previous item of the day; null for the day's first item. */
  travelFromPrevious: {
    profile: 'driving' | 'walking';
    durationS: number;
    distanceM: number;
    /** True when the routing service failed and this is a straight-line guess. */
    estimated: boolean;
  } | null;
}

/** PlanView: only days that have items are listed. */
export interface Plan {
  id: string;
  tripId: string;
  versionNo: number;
  status: PlanStatus;
  createdAt: string;
  validation: {
    errors: PlanIssue[];
    warnings: PlanIssue[];
    totals: PlanTotals;
    validatedAt: string;
  };
  days: { dayNo: number; date: string; items: PlanItem[] }[];
}

/** DayForecast in server/src/services/forecastService.ts. */
export type DayForecast = { dayNo: number; date: string } & (
  | {
      status: 'available';
      rainChancePct: number | null;
      precipitationMm: number | null;
      maxTemperatureC: number | null;
    }
  | { status: 'not_available_yet'; lastForecastDate: string }
  | { status: 'past' }
  | { status: 'unavailable' }
);

/** What an owner or editor may change on an item. Null clears it. */
export interface ItemChange {
  costPerPerson?: string | null;
  notes?: string | null;
}

/** The API's limit on an item's notes (plainText(500) in routes/plans.ts). */
export const NOTES_MAX_LENGTH = 500;

const tripPath = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`;
const planPath = (planId: string) => `/plans/${encodeURIComponent(planId)}`;

/** Every plan of a trip, and each version under it. */
export const plansKey = (tripId: string) => ['trips', tripId, 'plans'] as const;
export const planKey = (tripId: string, planId: string) => [...plansKey(tripId), planId] as const;
export const forecastKey = (tripId: string) => ['trips', tripId, 'forecast'] as const;

export async function listPlans(tripId: string): Promise<PlanSummary[]> {
  return (await apiFetch<{ plans: PlanSummary[] }>(`${tripPath(tripId)}/plans`)).plans;
}

export async function getPlan(planId: string): Promise<Plan> {
  return (await apiFetch<{ plan: Plan }>(planPath(planId))).plan;
}

/**
 * Owner only. The server checks the plan again first; a plan with errors is refused with
 * 409 PLAN_HAS_ERRORS, and its stored report is updated either way.
 */
export async function acceptPlan(planId: string): Promise<Plan> {
  return (await apiFetch<{ plan: Plan }>(`${planPath(planId)}/accept`, { method: 'POST' })).plan;
}

/** Owner or editor. Returns the whole plan, checked again. */
export async function updatePlanItem(itemId: string, change: ItemChange): Promise<Plan> {
  const path = `/plan-items/${encodeURIComponent(itemId)}`;
  return (await apiFetch<{ plan: Plan }>(path, { method: 'PATCH', body: change })).plan;
}

export async function getForecast(tripId: string): Promise<DayForecast[]> {
  return (await apiFetch<{ days: DayForecast[] }>(`${tripPath(tripId)}/forecast`)).days;
}
