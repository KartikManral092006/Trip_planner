import type { PrismaClient } from '../db.ts';
import type { Logger } from '../lib/logger.ts';
import { createPostgresCache } from './cache.ts';
import type { HttpDeps } from './http.ts';
import { createNominatimProvider, NOMINATIM_RULE } from './places.nominatim.ts';
import type { PlaceProvider } from './places.ts';
import { createLimiter, createPostgresSlotStore } from './rateLimiter.ts';
import { estimateOnlyRouting, type RoutingProvider } from './routing.ts';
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

export function createLiveProviders(deps: {
  prisma: PrismaClient;
  logger: Logger;
  userAgent: string;
  fetch?: typeof globalThis.fetch;
}): Providers {
  const { prisma, logger, userAgent } = deps;
  const http: HttpDeps = { fetch: deps.fetch ?? globalThis.fetch, logger };
  const cache = createPostgresCache(prisma);
  const store = createPostgresSlotStore(prisma);

  return {
    places: createNominatimProvider({
      http,
      cache,
      userAgent,
      limiter: createLimiter({
        provider: 'nominatim',
        rule: NOMINATIM_RULE,
        store,
        maxWaitMs: MAX_QUEUE_WAIT_MS,
      }),
    }),
    weather: createOpenMeteoProvider({
      http,
      cache,
      userAgent,
      limiter: createLimiter({
        provider: 'openmeteo',
        rule: OPEN_METEO_RULE,
        store,
        maxWaitMs: MAX_QUEUE_WAIT_MS,
      }),
    }),
    // The openrouteservice client comes at the end of Phase 2, once ORS_API_KEY and the
    // free-plan quotas are known. Until then every leg is a marked estimate.
    routing: estimateOnlyRouting,
  };
}
