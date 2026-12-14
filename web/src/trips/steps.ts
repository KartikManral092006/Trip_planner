import type { Run, RunStep } from '../api/agent.ts';
import { formatMinutes } from '../lib/duration.ts';

/*
 * What the assistant did, in words a member can follow ("Searching places: museums in
 * Jaipur"), from the steps the server recorded (server/src/agent/runner.ts). The arguments
 * and results of each tool are those of server/src/agent/tools; anything not in the
 * expected shape is described in general words rather than shown raw.
 *
 * The model's own replies are left out when they worked: between two tools they only say
 * which tool comes next, which the next line shows anyway.
 */

export interface StepLine {
  stepNo: number;
  /** What the assistant did. */
  action: string;
  /** What came of it, when there is something to say. */
  outcome: string | null;
  ok: boolean;
}

/** Plural names for the place categories of search_places (PLACE_CATEGORIES on the server). */
const CATEGORY_NAMES: Record<string, string> = {
  attraction: 'sights',
  museum: 'museums',
  place_of_worship: 'places of worship',
  castle: 'castles',
  monument: 'monuments',
  memorial: 'memorials',
  ruins: 'ruins',
  viewpoint: 'viewpoints',
  park: 'parks',
  garden: 'gardens',
  nature_reserve: 'nature reserves',
  beach: 'beaches',
  waterfall: 'waterfalls',
  zoo: 'zoos',
  theme_park: 'theme parks',
  restaurant: 'restaurants',
  cafe: 'cafés',
  fast_food: 'fast-food places',
  bar: 'bars and pubs',
  marketplace: 'markets',
  mall: 'shopping malls',
};

// Trip dates have no time zone: read and shown at UTC, as in lib/tripDates.ts.
const DAY_FORMAT = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

type Fields = Record<string, unknown>;

const fieldsOf = (value: unknown): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {};

const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const numberOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Model text can be long: keep a line short enough to read. */
function clip(text: string, max = 80): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function formatDay(date: string | null): string | null {
  if (date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const day = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(day.getTime()) ? null : DAY_FORMAT.format(day);
}

/**
 * The names search_places returned for each short place ID (D61), so a later travel-time
 * step can say "Amber Fort to Hawa Mahal" rather than repeat the IDs.
 */
function placeNames(steps: RunStep[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const step of steps) {
    if (step.toolName !== 'search_places' || !step.ok) continue;
    const places = fieldsOf(step.result).places;
    if (!Array.isArray(places)) continue;
    for (const place of places) {
      const { placeId, name } = fieldsOf(place);
      const id = textOf(placeId);
      const shown = textOf(name);
      if (id !== null && shown !== null) names.set(id, shown);
    }
  }
  return names;
}

function searchPlaces(step: RunStep, destination: string): Omit<StepLine, 'stepNo' | 'ok'> {
  const args = fieldsOf(step.args);
  const category = textOf(args.category);
  const name = textOf(args.name);
  const action =
    category !== null
      ? `Searching places: ${CATEGORY_NAMES[category] ?? clip(category.replaceAll('_', ' '))} in ${destination}`
      : name !== null
        ? `Searching places: “${clip(name)}”`
        : 'Searching places';
  const places = fieldsOf(step.result).places;
  const outcome = Array.isArray(places)
    ? places.length === 0
      ? 'Found none.'
      : `Found ${plural(places.length, 'place', 'places')}.`
    : null;
  return { action, outcome };
}

function travelTime(step: RunStep, names: Map<string, string>): Omit<StepLine, 'stepNo' | 'ok'> {
  const args = fieldsOf(step.args);
  const nameOf = (ref: unknown) => {
    const id = textOf(ref);
    return id === null ? null : (names.get(id) ?? clip(id));
  };
  const from = nameOf(args.fromPlaceId);
  const to = nameOf(args.toPlaceId);
  const action =
    from !== null && to !== null
      ? `Checking travel time: ${from} to ${to}`
      : 'Checking travel time';
  const result = fieldsOf(step.result);
  const minutes = numberOf(result.durationMin);
  const km = numberOf(result.distanceKm);
  if (minutes === null) return { action, outcome: null };
  const by = result.profile === 'walking' ? 'on foot' : 'by car';
  // Travel times come from a routing service and are marked as estimates (PLAN.md section 13).
  const distance = km === null ? '' : `, ${km} km`;
  return { action, outcome: `Estimated ${formatMinutes(minutes)} ${by}${distance}.` };
}

function forecast(step: RunStep): Omit<StepLine, 'stepNo' | 'ok'> {
  const day = formatDay(textOf(fieldsOf(step.args).date));
  const action = day === null ? 'Checking the weather' : `Checking the weather for ${day}`;
  const result = fieldsOf(step.result);
  switch (result.status) {
    case 'available': {
      const parts: string[] = [];
      const max = numberOf(result.maxTemperatureC);
      const rain = numberOf(result.rainChancePct);
      if (max !== null) parts.push(`up to ${Math.round(max)}°C`);
      if (rain !== null) parts.push(`${Math.round(rain)}% chance of rain`);
      const said = parts.join(', ');
      return {
        action,
        outcome: said === '' ? 'Forecast found.' : `Forecast: ${said}.`,
      };
    }
    case 'not_available_yet':
      return { action, outcome: 'No forecast yet: the day is too far ahead.' };
    case 'past':
      return { action, outcome: 'That day has passed.' };
    default:
      return { action, outcome: null };
  }
}

function saveDraft(step: RunStep): Omit<StepLine, 'stepNo' | 'ok'> {
  const result = fieldsOf(step.result);
  const version = numberOf(result.versionNo);
  if (version === null || !Array.isArray(result.errors)) {
    return { action: 'Saving a draft plan', outcome: null };
  }
  const errors = result.errors.length;
  const warnings = Array.isArray(result.warnings) ? result.warnings.length : 0;
  const found =
    errors === 0
      ? warnings === 0
        ? 'no problems found'
        : `no errors, ${plural(warnings, 'warning', 'warnings')}`
      : warnings === 0
        ? plural(errors, 'error', 'errors')
        : `${plural(errors, 'error', 'errors')}, ${plural(warnings, 'warning', 'warnings')}`;
  return { action: 'Saving a draft plan', outcome: `Saved as version ${version}: ${found}.` };
}

function describeTool(
  step: RunStep,
  destination: string,
  names: Map<string, string>,
): Omit<StepLine, 'stepNo' | 'ok'> {
  switch (step.toolName) {
    case 'search_places':
      return searchPlaces(step, destination);
    case 'get_travel_time':
      return travelTime(step, names);
    case 'get_forecast':
      return forecast(step);
    case 'get_trip_context':
      return {
        action: "Reading the trip's dates, budgets and everyone's preferences",
        outcome: null,
      };
    case 'save_draft_plan':
      return saveDraft(step);
    case 'finish':
      return { action: 'Writing a summary for the group', outcome: null };
    default: {
      // A tool the model made up: the server refused it. Its name is the model's text.
      const name = textOf(step.toolName);
      return {
        action: name === null ? 'Using a tool' : `Using a tool: ${clip(name)}`,
        outcome: null,
      };
    }
  }
}

/** The steps worth showing, in the order they happened. */
export function describeSteps(steps: RunStep[], destination: string): StepLine[] {
  const names = placeNames(steps);
  const lines: StepLine[] = [];
  for (const step of [...steps].sort((a, b) => a.stepNo - b.stepNo)) {
    if (step.kind === 'model') {
      if (!step.ok) {
        lines.push({
          stepNo: step.stepNo,
          action: 'Waiting for the language model',
          outcome: 'It did not answer.',
          ok: false,
        });
      }
      continue;
    }
    const line = describeTool(step, destination, names);
    lines.push({
      stepNo: step.stepNo,
      action: line.action,
      // A failed tool's message is written for the model, not for people.
      outcome: step.ok ? line.outcome : "Didn't work.",
      ok: step.ok,
    });
  }
  return lines;
}

/** True when the run saved at least one draft plan, which the Plan tab shows. */
export function savedADraft(steps: RunStep[]): boolean {
  return steps.some((step) => step.toolName === 'save_draft_plan' && step.ok);
}

/** The version number of the last draft the run saved, when its result says. */
export function lastSavedVersion(steps: RunStep[]): number | null {
  let version: number | null = null;
  for (const step of [...steps].sort((a, b) => a.stepNo - b.stepNo)) {
    if (step.toolName !== 'save_draft_plan' || !step.ok) continue;
    version = numberOf(fieldsOf(step.result).versionNo) ?? version;
  }
  return version;
}

/** How the run stands or how it ended, in a sentence. */
export function runOutcome(run: Pick<Run, 'status' | 'stopReason'>): string {
  switch (run.status) {
    case 'running':
      return 'Working on it…';
    case 'succeeded':
      return 'Finished.';
    case 'stopped':
      return 'Stopped by a member of the group.';
    case 'failed':
      switch (run.stopReason) {
        case 'step_limit':
          return 'Stopped early: it used all the steps one request may take.';
        case 'time_limit':
          return 'Stopped early: it ran out of time.';
        case 'token_limit':
          return 'Stopped early: it wrote as much as one request may.';
        case 'llm_error':
          return 'Stopped early: the language model service did not answer. Try again later.';
        case 'server_shutdown':
        case 'server_restart':
          return 'Stopped early: the server restarted while it was working.';
        default:
          return 'Stopped early: something went wrong on the server.';
      }
  }
}
