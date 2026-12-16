import type { PrismaClient } from '../db.ts';
import type { Logger } from '../lib/logger.ts';
import { createPostgresCache, type ApiCache } from './cache.ts';
import type { HttpDeps } from './http.ts';
import { createNominatimProvider, NOMINATIM_RULE } from './places.nominatim.ts';
import type { PlaceProvider } from './places.ts';
import type { ProviderName } from './errors.ts';
import {
  createLimiter,
  createPostgresSlotStore,
  type Limiter,
  type SlotStore,
} from './rateLimiter.ts';
import { createOrsRouting, ORS_RULE } from './routing.ors.ts';
import { estimateOnlyRouting, withEstimateFallback, type RoutingProvider } from './routing.ts';
import { createOpenMeteoProvider, OPEN_METEO_RULE } from './weather.openmeteo.ts';
import type { WeatherProvider } from './weather.ts';

/*
 * Builds the real providers: one shared Postgres-backed cache and slot store, so the
 * server, scripts and the evaluation all respect the same limits.
 */

export interface Providers {
  places: PlaceProvider;
  weather: WeatherProvider;
  routing: RoutingProvider;
}

/** Longest a request may wait in the queue before it is refused as "busy". */
const MAX_QUEUE_WAIT_MS = 30_000;

/**
 * Lets a caller put its own pacing in front of a service's shared one: the evaluation
 * spaces its Nominatim requests 15 s apart (P1, D84). The default changes nothing.
 */
export type WrapLimiter = (provider: ProviderName, limiter: Limiter) => Limiter;
const unchanged: WrapLimiter = (_provider, limiter) => limiter;

const openMeteo = (
  http: HttpDeps,
  cache: ApiCache,
  store: SlotStore,
  userAgent: string,
  wrap: WrapLimiter = unchanged,
) =>
  createOpenMeteoProvider({
    http,
    cache,
    userAgent,
    limiter: wrap(
      'openmeteo',
      createLimiter({
        provider: 'openmeteo',
        rule: OPEN_METEO_RULE,
        store,
        maxWaitMs: MAX_QUEUE_WAIT_MS,
      }),
    ),
  });

/** The weather provider alone, for the forecast job: same cache and limits as the API. */
export function createLiveWeather(deps: {
  prisma: PrismaClient;
  logger: Logger;
  userAgent: string;
  fetch?: typeof globalThis.fetch;
}): WeatherProvider {
  const http: HttpDeps = { fetch: deps.fetch ?? globalThis.fetch, logger: deps.logger };
  return openMeteo(
    http,
    createPostgresCache(deps.prisma),
    createPostgresSlotStore(deps.prisma),
    deps.userAgent,
  );
}

export function createLiveProviders(deps: {
  prisma: PrismaClient;
  logger: Logger;
  userAgent: string;
  /** Without a key every travel time is an estimate (allowed outside production only). */
  orsApiKey: string | undefined;
  /**
   * Every travel time a straight-line estimate, and openrouteservice never called: the
   * evaluation's fixed conditions (D89). The key, if any, is ignored.
   */
  estimatesOnly?: boolean;
  fetch?: typeof globalThis.fetch;
  wrapLimiter?: WrapLimiter;
}): Providers {
  const { prisma, logger, userAgent, orsApiKey } = deps;
  const wrap = deps.wrapLimiter ?? unchanged;
  const http: HttpDeps = { fetch: deps.fetch ?? globalThis.fetch, logger };
  const cache = createPostgresCache(prisma);
  const store = createPostgresSlotStore(prisma);

  const estimatesOnly = deps.estimatesOnly === true;
  if (orsApiKey === undefined && !estimatesOnly) {
    logger.warn('ORS_API_KEY is not set: every travel time will be a straight-line estimate');
  }

  return {
    places: createNominatimProvider({
      http,
      cache,
      userAgent,
      limiter: wrap(
        'nominatim',
        createLimiter({
          provider: 'nominatim',
          rule: NOMINATIM_RULE,
          store,
          maxWaitMs: MAX_QUEUE_WAIT_MS,
        }),
      ),
    }),
    weather: openMeteo(http, cache, store, userAgent, wrap),
    // Any routing failure (outage, quota, no route) becomes a marked estimate.
    routing:
      estimatesOnly || orsApiKey === undefined
        ? estimateOnlyRouting
        : withEstimateFallback(
            createOrsRouting({
              http,
              cache,
              userAgent,
              apiKey: orsApiKey,
              limiter: wrap(
                'ors',
                createLimiter({
                  provider: 'ors',
                  rule: ORS_RULE,
                  store,
                  maxWaitMs: MAX_QUEUE_WAIT_MS,
                }),
              ),
            }),
            logger,
          ),
  };
}
