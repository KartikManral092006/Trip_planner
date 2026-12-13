import { z } from 'zod';
import { cached, cacheKey, type ApiCache } from './cache.ts';
import { ProviderError } from './errors.ts';
import { requestJson, type HttpDeps } from './http.ts';
import { nominatimResultsSchema, toGeocodeCandidate, toPlaceResult } from './nominatim.schema.ts';
import {
  normaliseQuery,
  type PlaceCategory,
  type PlaceProvider,
  type PlaceSearch,
} from './places.ts';
import type { Limiter, SlotRule } from './rateLimiter.ts';

/*
 * Nominatim (OpenStreetMap) client. Usage policy:
 * https://operations.osmfoundation.org/policies/nominatim/ (rules applied: DECISIONS.md P1).
 *
 * - At most 1 request per second for the whole application: one shared limiter, slots
 *   1.1 s apart, kept in Postgres so every process shares it.
 * - A User-Agent naming the app and a contact email.
 * - Every answer cached for 30 days; places stored once by OSM type and ID.
 * - Called only when a user submits a search or creates a trip (later: when the agent
 *   calls its tool). Never per keystroke, never in a loop over categories or areas.
 * - Searches are bounded to the destination's box.
 * - On 403 or 429 it stops calling Nominatim altogether, until a human clears the block.
 */

export const NOMINATIM_BASE_URL = 'https://nominatim.openstreetmap.org';
export const NOMINATIM_RULE: SlotRule = { gapMs: 1100 };
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const GEOCODE_LIMIT = 5;
// More than the 8 a search returns, because results that are not places to visit are
// dropped. It is still one request.
const SEARCH_LIMIT = 20;

/**
 * Bracketed special phrases restrict a search to one OSM tag. Each phrase is a singular
 * row of https://wiki.openstreetmap.org/wiki/Nominatim/Special_Phrases/EN (revision
 * 2861977, last edited 2 June 2025), checked word for word.
 */
export const CATEGORY_PHRASES: Record<PlaceCategory, string> = {
  attraction: '[attraction]', // tourism=attraction
  museum: '[museum]', // tourism=museum
  place_of_worship: '[place of worship]', // amenity=place_of_worship
  castle: '[castle]', // historic=castle
  monument: '[monument]', // historic=monument
  memorial: '[memorial]', // historic=memorial
  ruins: '[ruin]', // historic=ruins (the singular row is "Ruin")
  viewpoint: '[viewpoint]', // tourism=viewpoint
  park: '[park]', // leisure=park
  garden: '[garden]', // leisure=garden
  nature_reserve: '[nature reserve]', // leisure=nature_reserve
  beach: '[beach]', // natural=beach
  waterfall: '[waterfall]', // waterway=waterfall
  zoo: '[zoo]', // tourism=zoo
  theme_park: '[theme park]', // tourism=theme_park
  restaurant: '[restaurant]', // amenity=restaurant
  cafe: '[cafe]', // amenity=cafe
  fast_food: '[fast food]', // amenity=fast_food
  bar: '[bar]', // amenity=bar and amenity=pub
  marketplace: '[marketplace]', // amenity=marketplace
  mall: '[mall]', // shop=mall
};

/**
 * OSM categories that are not places to visit: roads, neighbourhoods and administrative
 * areas often carry a landmark's name (data spike: "Laxman Jhula" found four road
 * segments). Dropped from searches (data spike proposal 3).
 */
export const NON_VISITABLE_CATEGORIES: ReadonlySet<string> = new Set([
  'highway',
  'place',
  'boundary',
]);

/** The query parameters of a search. Exported so tests and the fixture script use the same. */
export function searchParams(search: PlaceSearch): Record<string, string> {
  const { box } = search;
  return {
    q:
      search.category === undefined
        ? normaliseQuery(search.name)
        : CATEGORY_PHRASES[search.category],
    format: 'jsonv2',
    // x is longitude, y is latitude; any two opposite corners. bounded=1 makes it a filter.
    viewbox: `${box.west},${box.north},${box.east},${box.south}`,
    bounded: '1',
    limit: String(SEARCH_LIMIT),
    namedetails: '1',
    'accept-language': 'en',
  };
}

export function geocodeParams(query: string): Record<string, string> {
  return {
    q: normaliseQuery(query),
    format: 'jsonv2',
    limit: String(GEOCODE_LIMIT),
    'accept-language': 'en',
  };
}

export interface NominatimDeps {
  http: HttpDeps;
  cache: ApiCache;
  limiter: Limiter;
  userAgent: string;
  baseUrl?: string;
}

export function createNominatimProvider(deps: NominatimDeps): PlaceProvider {
  const { http, cache, limiter, userAgent } = deps;
  const baseUrl = deps.baseUrl ?? NOMINATIM_BASE_URL;
  const { logger } = http;

  function parse(body: unknown) {
    const parsed = nominatimResultsSchema.safeParse(body);
    if (!parsed.success) {
      logger.error('nominatim answer has an unexpected shape', {
        provider: 'nominatim',
        issues: z.prettifyError(parsed.error),
      });
      throw new ProviderError(
        'nominatim',
        'bad_response',
        "Nominatim's answer has an unexpected shape.",
        {
          cause: parsed.error,
        },
      );
    }
    return parsed.data;
  }

  /**
   * Sends one request, unless the answer is cached, and returns the parsed results. Only
   * answers that parse are cached, so a garbled answer is never served for 30 days.
   */
  async function get(params: Record<string, string>) {
    const url = new URL('/search', baseUrl);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);

    const { response, fetchedAt } = await cached(
      cache,
      logger,
      {
        provider: 'nominatim',
        key: cacheKey('nominatim', { path: url.pathname, ...params }),
        ttlMs: CACHE_TTL_MS,
      },
      async () => {
        try {
          const { body } = await requestJson(
            { provider: 'nominatim', url, headers: { 'User-Agent': userAgent }, limiter },
            http,
          );
          parse(body); // throws before caching if the shape is wrong
          return body;
        } catch (error) {
          if (error instanceof ProviderError && (error.status === 403 || error.status === 429)) {
            // The policy says access can be withdrawn. Do not retry in a loop: stop
            // calling altogether and tell a human (PLAN.md section 10).
            const reason = `HTTP ${error.status} on ${new Date().toISOString()}`;
            await limiter.block(reason);
            logger.error('nominatim refused our requests; all calls to it are stopped', {
              provider: 'nominatim',
              status: error.status,
              action:
                'Check the usage policy and logs, then run: npm run providers:unblock -- nominatim',
            });
            throw new ProviderError(
              'nominatim',
              'blocked',
              `Nominatim refused our requests (${reason}).`,
              {
                status: error.status,
                cause: error,
              },
            );
          }
          throw error;
        }
      },
    );
    // Parsed again on every read, so a cached entry is checked against the current schema.
    return { results: parse(response), fetchedAt };
  }

  return {
    async geocode(query) {
      const { results } = await get(geocodeParams(query));
      return results.map(toGeocodeCandidate);
    },

    async search(search) {
      const { results, fetchedAt } = await get(searchParams(search));
      return results
        .filter((result) => !NON_VISITABLE_CATEGORIES.has(result.category))
        .map((result) => toPlaceResult(result, fetchedAt));
    },
  };
}
