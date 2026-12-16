import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { cleanLine } from '../server/src/agent/prompt.ts';
import type { PrismaClient } from '../server/src/db.ts';
import type { Interest } from '../server/src/domain/interests.ts';
import { formatClockTime } from '../server/src/planning/clock.ts';
import { VALIDATION_SETTINGS } from '../server/src/planning/settings.ts';
import type { TravelProfile } from '../server/src/providers/routing.ts';
import type { BaselinePlan } from './baseline.ts';
import { seededRandom, type System, SYSTEMS } from './metrics.ts';
import {
  type AgentAttempt,
  type BaselineAttempt,
  countedAttempt,
  type ScenarioResults,
  stateOf,
} from './results.ts';
import { DESTINATIONS, type DestinationKey, type Scenario } from './scenarios.ts';

/*
 * The human's two sheets (PLAN.md section 12, D86), drawn once from the finished
 * evaluation:
 *
 * - A blind rating sheet: 15 possible scenarios where both systems saved a plan, each
 *   plan shown in the same form under a code. Each request appears once in each half of
 *   the sheet, the agent's plan first for half of them. The key saying which system made
 *   each plan is kept in a separate file.
 * - A place check sheet: 15 of the baseline's names the map matched (was it the place
 *   meant?) and 15 it did not find (is the place real, and on the map after all?).
 *
 * The draw is seeded and written once; the command refuses to draw again, so a sample can
 * never be redrawn after its results are seen.
 */

export const RATING_SEED = 20_261_217;
export const PLACE_SEED = 20_261_218;
export const RATED_SCENARIOS = 15;
export const PLACES_PER_KIND = 15;

// --- What a plan looks like on the sheet ---------------------------------------------

/** One item, in the form both systems can give: no addresses, costs or travel times. */
export interface SheetItem {
  start: string;
  end: string;
  name: string;
  outdoor: boolean;
  /** How to get there from the day's previous item; null for the first. */
  travel: TravelProfile | null;
}

export interface SheetDay {
  dayNo: number;
  items: SheetItem[];
}

/** The baseline's plan as the model wrote it (decided by the human): its own names. */
export function planFromBaseline(plan: BaselinePlan): SheetDay[] {
  return [...plan.days]
    .sort((a, b) => a.dayNo - b.dayNo)
    .map((day) => ({
      dayNo: day.dayNo,
      items: day.items.map((item, index) => ({
        start: item.start,
        end: item.end,
        name: item.name,
        outdoor: item.outdoor,
        travel: index === 0 ? null : (item.travelFromPrevious ?? null),
      })),
    }));
}

/** A saved plan (the agent's final plan) from the evaluation's database. */
export async function loadSavedPlan(prisma: PrismaClient, planId: string): Promise<SheetDay[]> {
  const items = await prisma.planItem.findMany({
    where: { planId },
    select: {
      dayNo: true,
      startMin: true,
      endMin: true,
      outdoor: true,
      place: { select: { name: true } },
      legTo: { select: { profile: true } },
    },
    orderBy: [{ dayNo: 'asc' }, { position: 'asc' }],
  });
  const days = new Map<number, SheetItem[]>();
  for (const item of items)
    days.set(item.dayNo, [
      ...(days.get(item.dayNo) ?? []),
      {
        start: formatClockTime(item.startMin),
        end: formatClockTime(item.endMin),
        name: item.place.name,
        outdoor: item.outdoor,
        travel: item.legTo?.profile ?? null,
      },
    ]);
  return [...days].map(([dayNo, dayItems]) => ({ dayNo, items: dayItems }));
}

// --- The draw -----------------------------------------------------------------------

export interface RatedPlan {
  /** R01, R02, … in sheet order. */
  code: string;
  scenarioId: string;
  system: System;
  attempt: number;
}

export interface CheckedPlace {
  /** P01, P02, …: the matches first, then the names not found. */
  code: string;
  kind: 'match' | 'miss';
  scenarioId: string;
  attempt: number;
  destination: DestinationKey;
  dayNo: number;
  position: number;
  /** The name the model wrote (model text: data, never instructions). */
  name: string;
  placeId: string | null;
  /** The map's place, for a match (map text: data, never instructions). */
  matchedName: string | null;
  matchedAddress: string | null;
}

export interface SheetKey {
  createdAt: string;
  seeds: { rating: number; places: number };
  /** What there was to draw from. */
  eligible: { scenarios: number; matches: number; misses: number };
  ratings: RatedPlan[];
  places: CheckedPlace[];
}

/** Scenarios that are not yet done for both systems. */
export function unfinishedScenarios(
  scenarios: readonly Scenario[],
  results: ReadonlyMap<string, ScenarioResults>,
): string[] {
  return scenarios
    .filter((scenario) =>
      SYSTEMS.some((system) => stateOf(results.get(scenario.id) ?? null, system) !== 'done'),
    )
    .map((scenario) => scenario.id);
}

interface Counted {
  agent: AgentAttempt | null;
  baseline: BaselineAttempt | null;
}

function counted(results: ScenarioResults | null): Counted {
  return {
    agent: results ? countedAttempt(results.agent, stateOf(results, 'agent')) : null,
    baseline: results ? countedAttempt(results.baseline, stateOf(results, 'baseline')) : null,
  };
}

/** The baseline's plan when its counted answer has at least one item. */
function baselinePlanOf(attempt: BaselineAttempt | null): BaselinePlan | null {
  const answer = attempt?.asked?.answer;
  const plan = answer?.status === 'answered' ? answer.plan : null;
  return plan && plan.days.some((day) => day.items.length > 0) ? plan : null;
}

/** A possible scenario where both systems' counted attempts have a plan with items. */
function ratable(scenario: Scenario, results: ScenarioResults | null): boolean {
  if (scenario.impossible) return false;
  const { agent, baseline } = counted(results);
  return (agent?.record?.finalPlan?.items ?? 0) > 0 && baselinePlanOf(baseline) !== null;
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const swap = out[i] as T;
    out[i] = out[j] as T;
    out[j] = swap;
  }
  return out;
}

const codeOf = (letter: string, index: number) => `${letter}${String(index + 1).padStart(2, '0')}`;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Draws both samples; refuses while any scenario is unfinished. */
export function drawSheets(input: {
  scenarios: readonly Scenario[];
  results: ReadonlyMap<string, ScenarioResults>;
  createdAt: Date;
}): SheetKey {
  const { scenarios, results } = input;
  const unfinished = unfinishedScenarios(scenarios, results);
  if (unfinished.length > 0)
    throw new Error(`drawSheets: ${unfinished.length} scenario(s) are not finished`);
  const resultsOf = (id: string) => results.get(id) ?? null;

  // Ratings: sorted first, so the file's order does not matter.
  const eligible = scenarios
    .filter((scenario) => ratable(scenario, resultsOf(scenario.id)))
    .map((scenario) => scenario.id)
    .sort(byText);
  const random = seededRandom(RATING_SEED);
  const chosen = shuffle(eligible, random).slice(0, RATED_SCENARIOS);
  // A random half (rounded up) shows the agent's plan first.
  const agentFirst = new Set(chosen.slice(0, Math.ceil(chosen.length / 2)));
  const firstHalf = shuffle(chosen, random);
  const secondHalf = shuffle(chosen, random);
  // Never the same request twice in a row, across the middle either.
  if (secondHalf.length > 1 && secondHalf[0] === firstHalf.at(-1))
    [secondHalf[0], secondHalf[1]] = [secondHalf[1] as string, secondHalf[0] as string];
  const order: { id: string; system: System }[] = [
    ...firstHalf.map((id) => ({ id, system: agentFirst.has(id) ? 'agent' : 'baseline' }) as const),
    ...secondHalf.map((id) => ({ id, system: agentFirst.has(id) ? 'baseline' : 'agent' }) as const),
  ];
  const ratings = order.map(({ id, system }, index): RatedPlan => {
    const attempt = counted(resultsOf(id))[system] as AgentAttempt | BaselineAttempt;
    return { code: codeOf('R', index), scenarioId: id, system, attempt: attempt.attempt };
  });

  // Places: each name once per city and outcome, since the same name in the same city
  // always gets the same lookup (D83).
  const distinct = new Map<string, Omit<CheckedPlace, 'code'>>();
  for (const scenario of [...scenarios].sort((a, b) => byText(a.id, b.id))) {
    const baseline = counted(resultsOf(scenario.id)).baseline;
    for (const place of baseline?.scored?.score.places ?? []) {
      const kind = place.found ? 'match' : 'miss';
      const key = [scenario.destination, kind, cleanLine(place.name, 100).toLowerCase()].join('\n');
      if (distinct.has(key)) continue;
      distinct.set(key, {
        kind,
        scenarioId: scenario.id,
        attempt: (baseline as BaselineAttempt).attempt,
        destination: scenario.destination,
        dayNo: place.dayNo,
        position: place.position,
        name: place.name,
        placeId: place.placeId,
        matchedName: place.matchedName,
        matchedAddress: place.matchedAddress,
      });
    }
  }
  const keys = [...distinct.keys()].sort(byText);
  const ofKind = (kind: CheckedPlace['kind']) =>
    keys.filter((key) => distinct.get(key)?.kind === kind);
  const placeRandom = seededRandom(PLACE_SEED);
  const drawn = [
    ...shuffle(ofKind('match'), placeRandom).slice(0, PLACES_PER_KIND),
    ...shuffle(ofKind('miss'), placeRandom).slice(0, PLACES_PER_KIND),
  ];

  return {
    createdAt: input.createdAt.toISOString(),
    seeds: { rating: RATING_SEED, places: PLACE_SEED },
    eligible: {
      scenarios: eligible.length,
      matches: ofKind('match').length,
      misses: ofKind('miss').length,
    },
    ratings,
    places: drawn.map((key, index) => ({
      code: codeOf('P', index),
      ...(distinct.get(key) as Omit<CheckedPlace, 'code'>),
    })),
  };
}

// --- The key file -------------------------------------------------------------------

const keySchema = z.object({
  createdAt: z.string(),
  seeds: z.object({ rating: z.int(), places: z.int() }),
  eligible: z.object({ scenarios: z.int(), matches: z.int(), misses: z.int() }),
  ratings: z.array(
    z.object({
      code: z.string().regex(/^R\d{2}$/),
      scenarioId: z.string(),
      system: z.enum(SYSTEMS),
      attempt: z.int().min(1),
    }),
  ),
  places: z.array(
    z.object({
      code: z.string().regex(/^P\d{2}$/),
      kind: z.enum(['match', 'miss']),
      scenarioId: z.string(),
      attempt: z.int().min(1),
      destination: z.enum(Object.keys(DESTINATIONS) as [DestinationKey, ...DestinationKey[]]),
      dayNo: z.int(),
      position: z.int(),
      name: z.string(),
      placeId: z.string().nullable(),
      matchedName: z.string().nullable(),
      matchedAddress: z.string().nullable(),
    }),
  ),
});

/** The key, or null when the sheets have not been drawn. */
export function readSheetKey(file: string): SheetKey | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const parsed = keySchema.safeParse(JSON.parse(text));
  if (!parsed.success)
    throw new Error(`${file} is not a sheet key: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Writes the key once: an existing key is never replaced, so the draw cannot be redone. */
export function writeSheetKey(file: string, key: SheetKey): void {
  writeFileSync(file, `${JSON.stringify(key, null, 2)}\n`, { flag: 'wx' });
}

// --- Reading what the sheets show ---------------------------------------------------

/** Each rated plan in the sheet's form, by code. */
export async function loadRatedPlans(
  prisma: PrismaClient,
  key: SheetKey,
  results: ReadonlyMap<string, ScenarioResults>,
): Promise<Map<string, SheetDay[]>> {
  const plans = new Map<string, SheetDay[]>();
  for (const rated of key.ratings) {
    const found = results.get(rated.scenarioId);
    const missing = () =>
      new Error(`${rated.code}: no ${rated.system} plan for ${rated.scenarioId}`);
    if (rated.system === 'agent') {
      const attempt = found?.agent.find((entry) => entry.attempt === rated.attempt);
      const planId = attempt?.record?.finalPlan?.planId;
      if (!planId) throw missing();
      plans.set(rated.code, await loadSavedPlan(prisma, planId));
    } else {
      const attempt = found?.baseline.find((entry) => entry.attempt === rated.attempt) ?? null;
      const plan = baselinePlanOf(attempt);
      if (!plan) throw missing();
      plans.set(rated.code, planFromBaseline(plan));
    }
  }
  return plans;
}

/** "N542886858" → its OpenStreetMap page; null for anything else. */
export function osmUrl(providerRef: string): string | null {
  const match = /^([NWR])(\d+)$/.exec(providerRef);
  if (!match) return null;
  const type = { N: 'node', W: 'way', R: 'relation' }[match[1] as 'N' | 'W' | 'R'];
  return `https://www.openstreetmap.org/${type}/${match[2]}`;
}

/** The OpenStreetMap page of each matched place, by code. */
export async function loadPlaceLinks(
  prisma: PrismaClient,
  key: SheetKey,
): Promise<Map<string, string | null>> {
  const ids = key.places.flatMap((place) => (place.placeId ? [place.placeId] : []));
  const rows = await prisma.place.findMany({
    where: { id: { in: ids }, provider: 'nominatim' },
    select: { id: true, providerRef: true },
  });
  const refOf = new Map(rows.map((row) => [row.id, row.providerRef]));
  return new Map(
    key.places.map((place) => {
      const ref = place.placeId ? refOf.get(place.placeId) : undefined;
      return [place.code, ref ? osmUrl(ref) : null];
    }),
  );
}

// --- Rendering ----------------------------------------------------------------------

/**
 * Text from the model, the map or a scenario, made safe to place in Markdown: one line,
 * no direction overrides, and no character that could start a link, an image, HTML,
 * emphasis or a table cell (PLAN.md rule 17).
 */
export function markdownText(text: string): string {
  return text
    .replace(/\p{Cc}/gu, ' ')
    .replace(/[‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_~[\]<>|]/g, (character) => `\\${character}`);
}

/** The web app's words for each interest (web/src/trips/labels.ts). */
const INTEREST_WORDS: Record<Interest, string> = {
  history: 'history',
  museums_art: 'museums and art',
  food: 'food',
  nature: 'nature',
  spiritual: 'spiritual places',
  shopping: 'shopping',
  nightlife: 'nightlife',
  adventure: 'adventure',
  relaxation: 'relaxation',
  architecture: 'architecture',
};

const PACE_WORDS = { relaxed: 'Relaxed', normal: 'Normal', packed: 'Packed' } as const;

const money = (amount: string, currency: string) =>
  `${Number(amount).toLocaleString('en-US', { maximumFractionDigits: 2 })} ${currency}`;

const MAP_CREDIT =
  'Map data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).';

function tripLines(scenario: Scenario): string[] {
  const { currency, categoryBudgets: budgets } = scenario;
  const daily = (label: string, amount: string | null) =>
    `${label} ${amount === null ? 'not set' : money(amount, currency)}`;
  const people = scenario.members.length;
  return [
    `**Trip:** ${scenario.lengthDays} day${scenario.lengthDays === 1 ? '' : 's'} in ` +
      `${DESTINATIONS[scenario.destination].name}, ${people} people. Daily budget per person: ` +
      [
        daily('stay', budgets.stay),
        daily('food', budgets.food),
        daily('local transport', budgets.local_transport),
        daily('other', budgets.other),
      ].join(', ') +
      '.',
    '',
    '| Member | Budget for the whole trip | Pace | Interests |',
    '| --- | --- | --- | --- |',
    ...scenario.members.map((member, index) => {
      const hours = VALIDATION_SETTINGS.paceLimitHours[member.pace];
      const interests = member.interests.map((interest) => INTEREST_WORDS[interest]).join(', ');
      return (
        `| ${String.fromCharCode(65 + index)} | ` +
        `${member.budgetPerPerson === null ? 'not given' : money(member.budgetPerPerson, currency)} | ` +
        `${PACE_WORDS[member.pace]} (up to ${hours} hours a day) | ${interests || 'none given'} |`
      );
    }),
    '',
    `**Request:** ${markdownText(scenario.request)}`,
  ];
}

function planLines(days: readonly SheetDay[], lengthDays: number): string[] {
  const byDay = new Map(days.map((day) => [day.dayNo, day.items]));
  const dayNos = [
    ...new Set([...Array.from({ length: lengthDays }, (_, i) => i + 1), ...byDay.keys()]),
  ].sort((a, b) => a - b);
  return dayNos.flatMap((dayNo) => {
    const items = byDay.get(dayNo) ?? [];
    return [
      '',
      `**Day ${dayNo}**`,
      '',
      ...(items.length === 0
        ? ['- Nothing planned.']
        : items.map((item) => {
            const notes = [
              ...(item.outdoor ? ['outdoors'] : []),
              ...(item.travel === null
                ? []
                : [`${item.travel === 'walking' ? 'walk' : 'drive'} from the previous place`]),
            ];
            return (
              `- ${item.start}–${item.end} ${markdownText(item.name)}` +
              (notes.length > 0 ? `; ${notes.join('; ')}` : '')
            );
          })),
    ];
  });
}

export function renderRatingSheet(
  key: SheetKey,
  scenarios: readonly Scenario[],
  plans: ReadonlyMap<string, readonly SheetDay[]>,
): string {
  const byId = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  const requests = new Set(key.ratings.map((rated) => rated.scenarioId)).size;
  return [
    '# Blind rating sheet',
    '',
    `Drawn ${key.createdAt.slice(0, 10)} from the finished evaluation: ${key.ratings.length} ` +
      `plans for ${requests} trip requests.`,
    '',
    '## How to rate',
    '',
    'Rate each plan from 1 to 5 on one question: would you follow this plan with this group?',
    '',
    '| Rating | Meaning |',
    '| --- | --- |',
    '| 1 | No: it does not work for this group or this request. |',
    '| 2 | Only after major changes. |',
    '| 3 | After a few changes. |',
    '| 4 | After small adjustments. |',
    '| 5 | Yes, as it is. |',
    '',
    '- Judge each plan against the request and the group shown with it. Every request appears ' +
      'twice, once in each half of the sheet, planned by two different planners. Rate each plan ' +
      'on its own; do not try to work out which planner made it.',
    '- Every plan is shown in the same form: times, place names, which items are outdoors, and ' +
      'whether you walk or drive from the previous place. Addresses, costs and travel times are ' +
      'left out because only one of the planners gives them.',
    '- Judge places from what you know; you need not look them up.',
    '- Write your ratings in `eval/human_ratings.csv`: a first line `code,rating,comment`, then ' +
      'one line per plan, such as `R07,3,` (the comment is optional; put a comment that contains ' +
      'a comma in double quotes). You can rate over several sittings: the report counts what ' +
      'is rated so far.',
    '- Do not open `eval/results/sheet-key.json` or `eval/results/runs/` until every plan is ' +
      'rated: they say which planner made each plan.',
    '',
    MAP_CREDIT,
    ...key.ratings.flatMap((rated) => {
      const scenario = byId.get(rated.scenarioId);
      const plan = plans.get(rated.code);
      if (!scenario || !plan)
        throw new Error(`renderRatingSheet: ${rated.code} has no scenario or plan`);
      return [
        '',
        '---',
        '',
        `## ${rated.code}`,
        '',
        ...tripLines(scenario),
        ...planLines(plan, scenario.lengthDays),
      ];
    }),
    '',
  ].join('\n');
}

/** An OpenStreetMap search for a name in a city; brackets encoded so Markdown keeps the link. */
const osmSearch = (name: string, city: string) =>
  `https://www.openstreetmap.org/search?query=${encodeURIComponent(
    `${cleanLine(name, 100)}, ${city}`,
  ).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)}`;

export function renderPlaceSheet(key: SheetKey, links: ReadonlyMap<string, string | null>): string {
  const matches = key.places.filter((place) => place.kind === 'match');
  const misses = key.places.filter((place) => place.kind === 'miss');
  const span = (places: CheckedPlace[]) =>
    places.length === 0 ? 'none' : `${places[0]?.code} to ${places.at(-1)?.code}`;
  const entry = (place: CheckedPlace) => {
    const city = DESTINATIONS[place.destination].name;
    const link = links.get(place.code) ?? null;
    return [
      '',
      `### ${place.code}`,
      '',
      `- City: ${city}`,
      `- The model wrote: ${markdownText(place.name)}`,
      place.kind === 'match'
        ? `- The map found: ${markdownText(place.matchedName ?? '')}, ` +
          `${markdownText(place.matchedAddress ?? '')}` +
          (link ? ` ([on OpenStreetMap](${link}))` : '')
        : `- [Search OpenStreetMap](${osmSearch(place.name, city)})`,
    ];
  };
  return [
    '# Place check sheet',
    '',
    `Drawn ${key.createdAt.slice(0, 10)} from the finished evaluation. The baseline wrote ` +
      "place names from memory. Each name was looked up on the map inside the trip's " +
      'destination, and the first result was taken (PLAN.md section 12). This sheet checks ' +
      'that matching by hand. It is not blind: every name here comes from the baseline.',
    '',
    `Drawn from ${key.eligible.matches} name${key.eligible.matches === 1 ? '' : 's'} the ` +
      `map matched and ${key.eligible.misses} it did not find (each name counted once per ` +
      'city).',
    '',
    'Write the verdicts in `eval/place_checks.csv`: a first line `code,verdict,comment`, then ' +
      'one line per place, such as `P07,right,` (the comment is optional; put a comment that ' +
      'contains a comma in double quotes).',
    '',
    MAP_CREDIT,
    '',
    `## Part 1: matches (${span(matches)})`,
    '',
    'The lookup found a place. Is it the place the model meant?',
    '',
    '- `right`: the same place.',
    '- `wrong`: a different place, such as a namesake, another branch, or a street named ' +
      'after it.',
    '- `unsure`: you cannot tell.',
    ...matches.flatMap(entry),
    '',
    `## Part 2: names not found (${span(misses)})`,
    '',
    'The lookup found nothing. Search for the place yourself:',
    '',
    '- `on_map`: it is on OpenStreetMap in this city, so the lookup missed it.',
    '- `elsewhere`: it exists in this city (on its own website or in a travel guide, for ' +
      'example) but not on OpenStreetMap.',
    '- `nowhere`: you could not find such a place in this city.',
    '- `unsure`: you cannot tell.',
    ...misses.flatMap(entry),
    '',
  ].join('\n');
}
