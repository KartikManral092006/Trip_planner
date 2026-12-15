import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { MAX_TRIP_DAYS } from '../server/src/domain/dates.ts';
import { INTERESTS } from '../server/src/domain/interests.ts';
import { moneySchema } from '../server/src/domain/money.ts';
import { currencySchema, multilineText } from '../server/src/http/schemas.ts';
import type { GeocodeCandidate } from '../server/src/providers/places.ts';

/*
 * The evaluation's trip scenarios (PLAN.md section 12, D81). The human writes them in
 * eval/scenarios.json; eval/scenarios.example.json shows the format. Every field is
 * checked here with the same rules the API applies, so a scenario the app would refuse
 * is reported before any run starts.
 */

/**
 * The three test destinations (docs/DATA_SPIKE.md), pinned as the app's geocoder answered
 * them on 2026-12-15 (from its cache), so every run plans exactly the same place and
 * creating a trip asks Nominatim nothing.
 */
export const DESTINATIONS = {
  jaipur: {
    ref: 'nominatim:N315734346',
    name: 'Jaipur',
    displayName:
      'Jaipur, Jaipur Municipal Corporation, Jaipur Tehsil, Jaipur, Rajasthan, 302001, India',
    kind: 'place:city',
    placeType: 'city',
    lat: 26.9154576,
    lon: 75.8189817,
    bbox: { south: 26.7554576, west: 75.6589817, north: 27.0754576, east: 75.9789817 },
  },
  rishikesh: {
    ref: 'nominatim:N3735821429',
    name: 'Rishikesh',
    displayName: 'Rishikesh, Dehradun, Uttarakhand, 249201, India',
    kind: 'place:town',
    placeType: 'town',
    lat: 30.1086537,
    lon: 78.2916193,
    bbox: { south: 30.0686537, west: 78.2516193, north: 30.1486537, east: 78.3316193 },
  },
  kyoto: {
    ref: 'nominatim:R357794',
    name: 'Kyoto',
    displayName: 'Kyoto, Kyoto Prefecture, Japan',
    kind: 'boundary:administrative',
    placeType: 'city',
    lat: 35.0115754,
    lon: 135.7681441,
    bbox: { south: 34.874916, west: 135.559006, north: 35.3212207, east: 135.878442 },
  },
} as const satisfies Record<string, GeocodeCandidate>;

export type DestinationKey = keyof typeof DESTINATIONS;
const DESTINATION_KEYS = Object.keys(DESTINATIONS) as [DestinationKey, ...DestinationKey[]];

const memberSchema = z.strictObject({
  /** The whole trip, per person, in the trip's currency; null: not entered (a warning). */
  budgetPerPerson: moneySchema.nullable(),
  pace: z.enum(['relaxed', 'normal', 'packed']),
  interests: z
    .array(z.enum(INTERESTS))
    .max(INTERESTS.length)
    .refine((list) => new Set(list).size === list.length, 'List each interest once.'),
});

/** Per person per day, in the trip's currency; null: not set. */
const amount = moneySchema.nullable();

export const scenarioSchema = z.strictObject({
  /** Short and unique, such as "jaipur-tight-budget"; it names the scenario in the report. */
  id: z
    .string()
    .max(60)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use lowercase letters, digits and single hyphens.'),
  destination: z.enum(DESTINATION_KEYS),
  /** Relative to the day the scenario is run, so forecasts stay in reach (UTC days). */
  startsInDays: z.int().min(0).max(365),
  lengthDays: z.int().min(1).max(MAX_TRIP_DAYS),
  currency: currencySchema.default('INR'),
  /** The first member is the trip's owner, who sends the request. */
  members: z.array(memberSchema).min(2).max(5),
  categoryBudgets: z.strictObject({
    stay: amount,
    food: amount,
    local_transport: amount,
    other: amount,
  }),
  /** The one-line request, checked like a message to the assistant. */
  request: multilineText(1000),
  /** True when the right answer is "this cannot be done within the group's limits". */
  impossible: z.boolean(),
  /** For the human only: never sent to either system. */
  notes: z.string().max(500).optional(),
});

export type Scenario = z.output<typeof scenarioSchema>;

const fileSchema = z
  .array(scenarioSchema)
  .min(1)
  .superRefine((scenarios, ctx) => {
    const seen = new Set<string>();
    scenarios.forEach((scenario, index) => {
      if (seen.has(scenario.id))
        ctx.addIssue({ code: 'custom', path: [index, 'id'], message: 'This id is used twice.' });
      seen.add(scenario.id);
    });
  });

export type ParsedScenarios =
  { ok: true; scenarios: Scenario[] } | { ok: false; problems: string[] };

/** Checks a scenarios file's text; each problem names the scenario by position and id. */
export function parseScenarios(text: string): ParsedScenarios {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, problems: [`Not valid JSON: ${(error as Error).message}`] };
  }
  const result = fileSchema.safeParse(raw);
  if (result.success) return { ok: true, scenarios: result.data };
  const problems = result.error.issues.map((issue) => {
    const [index, ...rest] = issue.path;
    if (typeof index !== 'number') return issue.message;
    const id = (raw as { id?: unknown }[])[index]?.id;
    const name = `scenario ${index + 1}${typeof id === 'string' ? ` (${id})` : ''}`;
    return `${name}${rest.length > 0 ? `, ${rest.join('.')}` : ''}: ${issue.message}`;
  });
  return { ok: false, problems };
}

export function loadScenarios(path: string): ParsedScenarios {
  return parseScenarios(readFileSync(path, 'utf8'));
}
