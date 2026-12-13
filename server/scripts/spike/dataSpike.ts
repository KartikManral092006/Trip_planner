/*
 * Phase 0 data spike (PLAN.md section 10). One-off exploration, NOT application code:
 * the real provider clients are built in Phase 2. This script is kept so the findings in
 * docs/DATA_SPIKE.md can be reproduced.
 *
 * Usage, from server/:   npm run spike -- "Destination one" "Destination two" ...
 * Optional:              --queries="museum,temple,cafe"
 *
 * Usage-policy safeguards (see docs/DECISIONS.md):
 * - One request at a time per service, with gaps wider than any limit (Nominatim: 2 s,
 *   against a policy maximum of 1 request per second).
 * - A User-Agent naming the app and a contact email, built from .env.
 * - Every response is cached on disk; a re-run sends nothing it has already asked.
 * - If Nominatim answers 403 or 429, the whole run stops. No retries anywhere.
 * - The openrouteservice key is sent in a header and is never logged or cached.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { buildUserAgent, loadConfig } from '../../src/config.ts';

const APP_VERSION = '0.1.0';
const CACHE_DIR = path.join(import.meta.dirname, 'cache');
const TIMEOUT_MS = 10_000;
const DEFAULT_QUERIES = ['museum', '[museum]', 'temple', 'fort', 'market', 'restaurant', 'cafe'];

type Service = 'nominatim' | 'ors' | 'openmeteo';

const MIN_GAP_MS: Record<Service, number> = { nominatim: 2_000, ors: 2_000, openmeteo: 1_000 };
const lastRequestAt: Record<Service, number> = { nominatim: 0, ors: 0, openmeteo: 0 };
let networkRequests = 0;

interface StoredResponse {
  status: number;
  body: unknown;
  rateLimitHeaders: Record<string, string>;
  fetchedAt: string;
}

class StopSpike extends Error {}

async function waitForTurn(service: Service): Promise<void> {
  const waitMs = lastRequestAt[service] + MIN_GAP_MS[service] - Date.now();
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
}

async function cachedFetch(
  service: Service,
  url: URL,
  init: { method?: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
): Promise<StoredResponse & { fromCache: boolean }> {
  // The key covers the request but never its headers, so the API key is not part of it.
  const method = init.method ?? 'GET';
  const key = createHash('sha256')
    .update(`${method} ${url.href}\n${init.body ?? ''}`)
    .digest('hex');
  const file = path.join(CACHE_DIR, `${service}-${key.slice(0, 16)}.json`);

  try {
    const stored = JSON.parse(await readFile(file, 'utf8')) as StoredResponse;
    return { ...stored, fromCache: true };
  } catch {
    // Not cached yet: fall through to the network.
  }

  await waitForTurn(service);
  networkRequests += 1;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: init.headers,
      body: init.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } finally {
    // Measure the gap from the end of this request, which is stricter than from its start.
    lastRequestAt[service] = Date.now();
  }

  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Keep non-JSON bodies as text; they are findings too.
  }
  const rateLimitHeaders = Object.fromEntries(
    [...response.headers].filter(([name]) => name.includes('ratelimit') || name === 'retry-after'),
  );
  const stored: StoredResponse = {
    status: response.status,
    body,
    rateLimitHeaders,
    fetchedAt: new Date().toISOString(),
  };

  // 2xx and 4xx answers are deterministic, so cache them; 5xx may be temporary.
  if (response.status < 500) await writeFile(file, JSON.stringify(stored, null, 2));

  if (service === 'nominatim' && (response.status === 403 || response.status === 429)) {
    throw new StopSpike(
      `Nominatim answered HTTP ${response.status}. Stopped all requests, as its usage policy ` +
        'requires. Do not re-run until the cause is understood.',
    );
  }
  return { ...stored, fromCache: false };
}

// ---------- Nominatim ----------

const nominatimResult = z.looseObject({
  place_id: z.number(),
  osm_type: z.string(),
  osm_id: z.number(),
  lat: z.string(),
  lon: z.string(),
  category: z.string(),
  type: z.string(),
  name: z.string(),
  display_name: z.string(),
  boundingbox: z.tuple([z.string(), z.string(), z.string(), z.string()]),
  extratags: z.record(z.string(), z.string()).nullish(),
});
type NominatimResult = z.infer<typeof nominatimResult>;

async function nominatimSearch(params: Record<string, string>, userAgent: string) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  for (const [name, value] of Object.entries({ format: 'jsonv2', ...params })) {
    url.searchParams.set(name, value);
  }
  const response = await cachedFetch('nominatim', url, {
    headers: { 'User-Agent': userAgent, 'Accept-Language': 'en' },
  });
  return { status: response.status, parsed: z.array(nominatimResult).safeParse(response.body) };
}

function summarizePlaces(results: NominatimResult[]) {
  const kinds: Record<string, number> = {};
  for (const place of results) {
    const kind = `${place.category}:${place.type}`;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  return {
    count: results.length,
    withName: results.filter((place) => place.name.trim() !== '').length,
    withOpeningHours: results.filter((place) => place.extratags?.opening_hours !== undefined)
      .length,
    kinds,
    sample: results.slice(0, 8).map((place) => ({
      name: place.name,
      kind: `${place.category}:${place.type}`,
      osm: `${place.osm_type}/${place.osm_id}`,
    })),
  };
}

// Rough size of a bounding box, to judge whether "search inside the destination" is sensible.
function boxSizeKm(minLat: number, maxLat: number, minLon: number, maxLon: number) {
  const kmPerDegree = 111.32;
  const midLatRadians = (((minLat + maxLat) / 2) * Math.PI) / 180;
  return {
    heightKm: Math.round((maxLat - minLat) * kmPerDegree),
    widthKm: Math.round((maxLon - minLon) * kmPerDegree * Math.cos(midLatRadians)),
  };
}

// ---------- openrouteservice ----------

const orsDirections = z.looseObject({
  routes: z
    .array(
      z.looseObject({
        summary: z.looseObject({
          distance: z.number().optional(),
          duration: z.number().optional(),
        }),
      }),
    )
    .min(1),
});

async function orsRoute(
  profile: string,
  coordinates: [[number, number], [number, number]], // [lon, lat] pairs
  apiKey: string,
  userAgent: string,
) {
  const url = new URL(`https://api.openrouteservice.org/v2/directions/${profile}`);
  const response = await cachedFetch('ors', url, {
    method: 'POST',
    headers: {
      Authorization: apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': userAgent,
    },
    body: JSON.stringify({ coordinates }),
  });
  const parsed = orsDirections.safeParse(response.body);
  const summary = parsed.success ? parsed.data.routes[0]?.summary : undefined;
  return {
    profile,
    status: response.status,
    durationS: summary?.duration,
    distanceM: summary?.distance,
    rateLimitHeaders: response.rateLimitHeaders,
    error: parsed.success ? undefined : JSON.stringify(response.body).slice(0, 300),
  };
}

// ---------- Open-Meteo ----------

const DAILY_VARIABLES = 'precipitation_probability_max,precipitation_sum,temperature_2m_max';

async function openMeteoForecast(
  lat: number,
  lon: number,
  extra: Record<string, string>,
  userAgent: string,
) {
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  const params = {
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    daily: DAILY_VARIABLES,
    timezone: 'auto',
    ...extra,
  };
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const response = await cachedFetch('openmeteo', url, { headers: { 'User-Agent': userAgent } });
  const body = response.body;
  const daily =
    typeof body === 'object' && body !== null && 'daily' in body ? body.daily : undefined;
  return {
    status: response.status,
    topLevelKeys: typeof body === 'object' && body !== null ? Object.keys(body) : [],
    daily,
    error: response.status === 200 ? undefined : JSON.stringify(body).slice(0, 300),
  };
}

// ---------- Exploration ----------

async function exploreDestination(
  destination: string,
  queries: string[],
  userAgent: string,
  orsKey: string | undefined,
) {
  console.log(`\n== ${destination}`);
  const geocode = await nominatimSearch({ q: destination, limit: '5' }, userAgent);
  if (!geocode.parsed.success) {
    return { destination, error: z.prettifyError(geocode.parsed.error) };
  }
  const [chosen, ...others] = geocode.parsed.data;
  if (!chosen) return { destination, error: 'no geocoding result' };

  const [minLat, maxLat, minLon, maxLon] = chosen.boundingbox.map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const box = boxSizeKm(minLat, maxLat, minLon, maxLon);
  console.log(`  geocoded: ${chosen.display_name} (${chosen.category}:${chosen.type})`);
  console.log(`  box: ${box.widthKm} km x ${box.heightKm} km; other matches: ${others.length}`);

  const viewbox = `${minLon},${maxLat},${maxLon},${minLat}`;
  const searches = [];
  let routePair: [NominatimResult, NominatimResult] | undefined;

  for (const query of queries) {
    const result = await nominatimSearch(
      { q: query, viewbox, bounded: '1', limit: '20', extratags: '1' },
      userAgent,
    );
    if (!result.parsed.success) {
      searches.push({ query, mode: 'bounded', shapeError: z.prettifyError(result.parsed.error) });
      console.log(`  ${query} (bounded): response shape mismatch`);
      continue;
    }
    const summary = summarizePlaces(result.parsed.data);
    searches.push({ query, mode: 'bounded', ...summary });
    console.log(`  ${query} (bounded): ${summary.count} results ${JSON.stringify(summary.kinds)}`);
    const [first, second] = result.parsed.data;
    if (!routePair && first && second) routePair = [first, second];
  }

  // Natural-language style with no bounding box, to compare against the bounded search.
  const naturalQuery = `${queries[0] ?? 'museum'} in ${destination}`;
  const natural = await nominatimSearch({ q: naturalQuery, limit: '20' }, userAgent);
  if (natural.parsed.success) {
    const summary = summarizePlaces(natural.parsed.data);
    searches.push({ query: naturalQuery, mode: 'natural, unbounded', ...summary });
    console.log(`  "${naturalQuery}" (unbounded): ${summary.count} results`);
  }

  const routes = [];
  if (!orsKey) {
    console.log('  routes: skipped (ORS_API_KEY not set in .env)');
  } else if (routePair) {
    const [from, to] = routePair;
    const coordinates: [[number, number], [number, number]] = [
      [Number(from.lon), Number(from.lat)],
      [Number(to.lon), Number(to.lat)],
    ];
    for (const profile of ['driving-car', 'foot-walking']) {
      const route = await orsRoute(profile, coordinates, orsKey, userAgent);
      routes.push({ from: from.name, to: to.name, ...route });
      console.log(
        `  route ${profile}: HTTP ${route.status}, ${route.durationS ?? '?'} s, ` +
          `${route.distanceM ?? '?'} m`,
      );
    }
  }

  const forecast = await openMeteoForecast(
    Number(chosen.lat),
    Number(chosen.lon),
    { forecast_days: '16' },
    userAgent,
  );
  console.log(`  forecast: HTTP ${forecast.status}`);

  return {
    destination,
    geocode: {
      chosen: {
        name: chosen.name,
        displayName: chosen.display_name,
        kind: `${chosen.category}:${chosen.type}`,
        osm: `${chosen.osm_type}/${chosen.osm_id}`,
        lat: chosen.lat,
        lon: chosen.lon,
        boundingbox: chosen.boundingbox,
        ...box,
      },
      otherMatches: others.map((place) => place.display_name),
    },
    searches,
    routes,
    forecast,
  };
}

function dateInDays(days: number): string {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { queries: { type: 'string' } },
  });
  if (positionals.length === 0) {
    console.error('Usage: npm run spike -- "Destination one" "Destination two" ...');
    process.exitCode = 1;
    return;
  }

  process.loadEnvFile(path.join(import.meta.dirname, '../../../.env'));
  const config = loadConfig();
  const userAgent = buildUserAgent(config, APP_VERSION);
  const queries =
    values.queries
      ?.split(',')
      .map((query) => query.trim())
      .filter(Boolean) ?? DEFAULT_QUERIES;
  await mkdir(CACHE_DIR, { recursive: true });

  const destinations = [];
  for (const destination of positionals) {
    destinations.push(
      await exploreDestination(destination, queries, userAgent, config.ORS_API_KEY),
    );
  }

  // One request beyond the documented 16-day horizon: the docs do not say what happens.
  const firstGeocode = destinations.find((entry) => entry.geocode !== undefined)?.geocode;
  const horizonProbe = firstGeocode
    ? await openMeteoForecast(
        Number(firstGeocode.chosen.lat),
        Number(firstGeocode.chosen.lon),
        { start_date: dateInDays(20), end_date: dateInDays(20) },
        userAgent,
      )
    : undefined;

  const report = {
    generatedAt: new Date().toISOString(),
    queries,
    networkRequests,
    destinations,
    openMeteoBeyondHorizonProbe: horizonProbe,
  };
  await writeFile(path.join(CACHE_DIR, 'summary.json'), JSON.stringify(report, null, 2));
  console.log(`\nDone. Network requests this run: ${networkRequests}.`);
  console.log(`Summary written to ${path.join(CACHE_DIR, 'summary.json')}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof StopSpike ? error.message : error);
  process.exitCode = 1;
});
