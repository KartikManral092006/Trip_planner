import { readFileSync, writeFileSync } from 'node:fs';
import { buildUserAgent, loadConfig } from '../../src/config.ts';
import { createPrismaClient } from '../../src/db.ts';
import type { BoundingBox, LatLon } from '../../src/domain/geo.ts';
import { createLogger } from '../../src/lib/logger.ts';
import { appVersion } from '../../src/lib/version.ts';
import { cacheKey, createPostgresCache } from '../../src/providers/cache.ts';
import { createLiveProviders } from '../../src/providers/live.ts';
import {
  nominatimResultsSchema,
  toGeocodeCandidate,
} from '../../src/providers/nominatim.schema.ts';
import { searchParams } from '../../src/providers/places.nominatim.ts';
import type { PlaceSearch } from '../../src/providers/places.ts';
import { routeRequest } from '../../src/providers/routing.ors.ts';
import type { RoutePoint, TravelProfile } from '../../src/providers/routing.ts';
import { forecastParams } from '../../src/providers/weather.openmeteo.ts';
import { searchBoxes } from '../../src/services/placeService.ts';

/*
 * Records real responses as test fixtures (PLAN.md rule 8: tests use recorded data,
 * never live services). Run from server/: npm run fixtures:record
 *
 * Requests go through the live clients, so they share the app's rate limiter (Nominatim
 * at most 1 per 1.1 s), cache and User-Agent. Anything already cached is not requested
 * again. The fixture is the raw answer read back from the cache, exactly as received.
 */

const FIXTURES = new URL('../../tests/fixtures/', import.meta.url);

const geocodeRecordings = JSON.parse(
  readFileSync(new URL('nominatim/geocode.json', FIXTURES), 'utf8'),
) as Record<string, unknown>;

/** The first geocoding match, as trip creation would store it: its box and its centre. */
function destinationOf(destination: 'kyoto' | 'rishikesh'): { box: BoundingBox; centre: LatLon } {
  const [first] = nominatimResultsSchema.parse(geocodeRecordings[destination]);
  if (!first) throw new Error(`no recorded geocode for ${destination}`);
  const candidate = toGeocodeCandidate(first);
  return { box: candidate.bbox, centre: { lat: candidate.lat, lon: candidate.lon } };
}

interface SearchRecording {
  file: string;
  why: string;
  destination: 'kyoto' | 'rishikesh';
  search: { name: string } | { category: 'museum' | 'waterfall' };
  /**
   * 'search' = the box the app searches for this kind of search (D30, D62); 'town' = as
   * geocoded. The name searches recorded on 2026-12-13 used the category box: D62 widened
   * name searches later, and the recorded provider in the tests ignores the box.
   */
  box: 'search' | 'town';
}

const SEARCHES: SearchRecording[] = [
  {
    file: 'search-kyoto-kinkaku-ji.json',
    why: 'Name search; namedetails for a place whose local name is in Japanese.',
    destination: 'kyoto',
    search: { name: 'Kinkaku-ji' },
    box: 'search',
  },
  {
    file: 'search-kyoto-museum.json',
    why: 'Category search with a bracketed special phrase.',
    destination: 'kyoto',
    search: { category: 'museum' },
    box: 'search',
  },
  {
    file: 'search-rishikesh-laxman-jhula.json',
    why: 'Roads named after a landmark: the non-visitable filter (data spike proposal 3).',
    destination: 'rishikesh',
    search: { name: 'Laxman Jhula' },
    box: 'search',
  },
  {
    file: 'search-rishikesh-waterfall-search-box.json',
    why: 'Waterfalls near Rishikesh, searched in the grown box (data spike proposal 4).',
    destination: 'rishikesh',
    search: { category: 'waterfall' },
    box: 'search',
  },
  {
    file: 'search-rishikesh-waterfall-town-box.json',
    why: 'The same search in the town box only, to show what the grown box adds.',
    destination: 'rishikesh',
    search: { category: 'waterfall' },
    box: 'town',
  },
  {
    file: 'search-rishikesh-no-match.json',
    why: 'A name with no match in the box (Nominatim returned []): the empty answer.',
    destination: 'rishikesh',
    search: { name: 'Neelkanth Mahadev Temple' },
    box: 'search',
  },
];

const config = loadConfig();
const logger = createLogger();
const prisma = createPrismaClient(config.DATABASE_URL);
const providers = createLiveProviders({
  prisma,
  logger,
  userAgent: buildUserAgent(config, appVersion()),
  orsApiKey: config.ORS_API_KEY,
});
const cache = createPostgresCache(prisma);

function save(file: string, fixture: object) {
  writeFileSync(new URL(file, FIXTURES), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`  saved tests/fixtures/${file}`);
}

try {
  for (const recording of SEARCHES) {
    const destination = destinationOf(recording.destination);
    const town = destination.box;
    const boxes = searchBoxes(destination);
    const box =
      recording.box === 'town' ? town : 'name' in recording.search ? boxes.name : boxes.category;
    const search = { box, ...recording.search } as PlaceSearch;
    const params = searchParams(search);

    const results = await providers.places.search(search);
    const raw = await cache.get(cacheKey('nominatim', { path: '/search', ...params }));
    if (!raw) throw new Error('the answer should be in the cache now');

    console.log(`\n${recording.file}: ${results.length} kept`);
    for (const place of results) {
      const outsideTown =
        place.lat < town.south ||
        place.lat > town.north ||
        place.lon < town.west ||
        place.lon > town.east;
      console.log(
        `  ${place.name} | local: ${place.localName ?? '-'} | ${place.category} | ` +
          `${place.lat.toFixed(4)},${place.lon.toFixed(4)}${outsideTown ? ' | OUTSIDE town box' : ''}`,
      );
    }
    save(`nominatim/${recording.file}`, {
      why: recording.why,
      recordedAt: raw.fetchedAt.toISOString(),
      request: { path: '/search', params },
      response: raw.response,
    });
  }

  const kyoto = toGeocodeCandidate(
    nominatimResultsSchema.parse(geocodeRecordings.kyoto)[0] ?? (undefined as never),
  );
  const lookup = await providers.weather.forecastFor(kyoto, '2099-01-01');
  console.log(`\nopen-meteo kyoto: ${lookup.status}`);
  const params = forecastParams(kyoto);
  const raw = await cache.get(cacheKey('openmeteo', { path: '/v1/forecast', ...params }));
  if (!raw) throw new Error('the forecast should be in the cache now');
  save('openmeteo/forecast-kyoto.json', {
    why: 'A 16-day daily forecast, as the client requests it.',
    recordedAt: raw.fetchedAt.toISOString(),
    request: { path: '/v1/forecast', params },
    response: raw.response,
  });

  // openrouteservice: two Kyoto places from the recorded searches, by car and on foot,
  // and one leg to a point in the middle of Lake Biwa, which no road reaches.
  if (config.ORS_API_KEY === undefined) throw new Error('Set ORS_API_KEY in .env first.');
  const kinkakuji: RoutePoint = { placeId: 'fixture:kinkaku-ji', lat: 35.0394, lon: 135.7292 };
  const koryoMuseum: RoutePoint = { placeId: 'fixture:koryo-museum', lat: 35.0543, lon: 135.7508 };
  const lakeBiwa: RoutePoint = { placeId: 'fixture:lake-biwa', lat: 35.25, lon: 136.08 };
  const legs: {
    file: string;
    why: string;
    from: RoutePoint;
    to: RoutePoint;
    profile: TravelProfile;
  }[] = [
    {
      file: 'route-kyoto-driving.json',
      why: 'A short drive between two Kyoto sights.',
      from: kinkakuji,
      to: koryoMuseum,
      profile: 'driving',
    },
    {
      file: 'route-kyoto-walking.json',
      why: 'The same two places on foot.',
      from: kinkakuji,
      to: koryoMuseum,
      profile: 'walking',
    },
    {
      file: 'route-no-road.json',
      why: 'A point in Lake Biwa with no road nearby: the "no route" answer, as cached.',
      from: kinkakuji,
      to: lakeBiwa,
      profile: 'driving',
    },
  ];
  for (const leg of legs) {
    const result = await providers.routing.travel(leg.from, leg.to, leg.profile);
    console.log(`\n${leg.file}: ${JSON.stringify(result)}`);
    const { path, body, cacheParams } = routeRequest(leg.from, leg.to, leg.profile);
    const raw = await cache.get(cacheKey('ors', cacheParams));
    if (!raw) {
      console.log('  not cached (the request failed); nothing saved');
      continue;
    }
    save(`ors/${leg.file}`, {
      why: leg.why,
      recordedAt: raw.fetchedAt.toISOString(),
      request: { method: 'POST', path, body },
      response: raw.response,
    });
  }
} finally {
  await prisma.$disconnect();
}
