import { z } from 'zod';
import { cached, cacheKey, type ApiCache } from './cache.ts';
import { ProviderError } from './errors.ts';
import { requestJson, type HttpDeps } from './http.ts';
import type { Limiter, SlotRule } from './rateLimiter.ts';
import type { RoutePoint, RoutingProvider, TravelLeg, TravelProfile } from './routing.ts';

/*
 * openrouteservice Directions client (DECISIONS.md P2 and D36).
 * Docs: https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/
 *
 * - Host: api.heigit.org. The old host api.openrouteservice.org was removed on
 *   2026-11-24 and answers 410 (HeiGIT forum announcements 7912 and 8189).
 * - POST /openrouteservice/v2/directions/{profile} with {"coordinates": [[lon, lat], [lon, lat]]} returns
 *   JSON; duration (s) and distance (m) are in routes[0].summary.
 * - Answers are cached for 30 days per (from place, to place, profile). A→B and B→A are
 *   separate entries: one-way streets can make them differ.
 * - "No route" answers (codes 2009 and 2010) are cached too: asking again would give the
 *   same answer and use up quota. The caller gets a ProviderError and, through
 *   withEstimateFallback, a marked estimate.
 * - The API key is sent in a header and is never part of a URL, cache key or log line.
 */

export const ORS_BASE_URL = 'https://api.heigit.org';
/** Provisional and deliberately low until the free-plan quotas are confirmed (D36). */
export const ORS_RULE: SlotRule = { gapMs: 3000, dailyLimit: 500 };
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * After the key is refused (401 or 403), skip the service for this long: every leg falls
 * back to an estimate at once instead of waiting for its rate-limit slot first (D44).
 * Cached legs are still served. Kept in memory: it only saves time, it is not a policy.
 */
export const REFUSAL_PAUSE_MS = 10 * 60 * 1000;

export const ORS_PROFILES: Record<TravelProfile, string> = {
  driving: 'driving-car',
  walking: 'foot-walking',
};

/** Error codes that mean "there is no route", not "something broke" (error-codes page). */
const NO_ROUTE_CODES: ReadonlySet<number> = new Set([
  2009, // Route could not be found between locations.
  2010, // Point was not found (no road within the snapping radius).
]);

const routeSchema = z.looseObject({
  routes: z
    .array(
      z.looseObject({
        summary: z.looseObject({
          duration: z.number().nonnegative(),
          distance: z.number().nonnegative(),
        }),
      }),
    )
    .min(1),
});

const errorBodySchema = z.looseObject({
  error: z.looseObject({ code: z.number().int(), message: z.string().optional() }),
});

/** What we cache for a "no route" answer; our own format, not the service's. */
const noRouteSchema = z.strictObject({
  noRoute: z.strictObject({ code: z.number().int(), message: z.string().optional() }),
});

/** Path, body and cache parameters for one leg. Exported for the fixture script and tests. */
export function routeRequest(from: RoutePoint, to: RoutePoint, profile: TravelProfile) {
  const path = `/openrouteservice/v2/directions/${ORS_PROFILES[profile]}`;
  const body = {
    coordinates: [
      [from.lon, from.lat],
      [to.lon, to.lat],
    ],
  };
  return { path, body, cacheParams: { path, from: from.placeId, to: to.placeId, body } };
}

type Answer =
  { kind: 'route'; duration: number; distance: number } | { kind: 'noRoute'; code: number };

function parseAnswer(body: unknown): Answer {
  const noRoute = noRouteSchema.safeParse(body);
  if (noRoute.success) return { kind: 'noRoute', code: noRoute.data.noRoute.code };

  const route = routeSchema.safeParse(body);
  const summary = route.data?.routes[0]?.summary;
  if (!summary) {
    throw new ProviderError(
      'ors',
      'bad_response',
      "openrouteservice's answer has an unexpected shape.",
      {
        cause: route.error,
      },
    );
  }
  return { kind: 'route', duration: summary.duration, distance: summary.distance };
}

export interface OrsDeps {
  http: HttpDeps;
  cache: ApiCache;
  limiter: Limiter;
  apiKey: string;
  userAgent: string;
  baseUrl?: string;
  now?: () => number;
}

export function createOrsRouting(deps: OrsDeps): RoutingProvider {
  const { http, cache, limiter, apiKey, userAgent } = deps;
  const baseUrl = deps.baseUrl ?? ORS_BASE_URL;
  const now = deps.now ?? Date.now;
  let pausedUntil = 0;

  return {
    async travel(from, to, profile): Promise<TravelLeg> {
      if (from.placeId === to.placeId) return { durationS: 0, distanceM: 0, estimated: false };

      const { path, body, cacheParams } = routeRequest(from, to, profile);
      const { response } = await cached(
        cache,
        http.logger,
        { provider: 'ors', key: cacheKey('ors', cacheParams), ttlMs: CACHE_TTL_MS },
        async () => {
          if (now() < pausedUntil) {
            throw new ProviderError(
              'ors',
              'paused',
              'openrouteservice refused our key recently; not asking again yet.',
            );
          }
          try {
            const answer = await requestJson(
              {
                provider: 'ors',
                url: new URL(path, baseUrl),
                method: 'POST',
                headers: {
                  Authorization: apiKey,
                  Accept: 'application/json',
                  'User-Agent': userAgent,
                },
                body,
                limiter,
              },
              http,
            );
            parseAnswer(answer.body); // throws before caching if the shape is wrong
            return answer.body;
          } catch (error) {
            if (error instanceof ProviderError && (error.status === 401 || error.status === 403)) {
              pausedUntil = now() + REFUSAL_PAUSE_MS;
              http.logger.warn('openrouteservice refused the key; using estimates for a while', {
                provider: 'ors',
                status: error.status,
                pauseMinutes: REFUSAL_PAUSE_MS / 60_000,
              });
            }
            // A 4xx carrying a "no route" code is an answer, not a failure: cache it.
            if (
              error instanceof ProviderError &&
              error.kind === 'http' &&
              (error.status ?? 0) < 500
            ) {
              const parsed = errorBodySchema.safeParse(error.cause);
              if (parsed.success && NO_ROUTE_CODES.has(parsed.data.error.code)) {
                return {
                  noRoute: { code: parsed.data.error.code, message: parsed.data.error.message },
                };
              }
            }
            throw error;
          }
        },
      );

      const answer = parseAnswer(response);
      if (answer.kind === 'noRoute') {
        throw new ProviderError(
          'ors',
          'http',
          `No route between the places (code ${answer.code}).`,
        );
      }
      return {
        durationS: Math.round(answer.duration),
        distanceM: Math.round(answer.distance),
        estimated: false,
      };
    },
  };
}
