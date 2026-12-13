import { distanceKm, type LatLon } from '../domain/geo.ts';
import type { Logger } from '../lib/logger.ts';
import { ProviderError } from './errors.ts';

/*
 * The routing provider interface (PLAN.md section 10), and the fallback used when the
 * routing service fails: straight-line distance times a detour factor, at a default
 * speed, marked as an estimate so the plan validator can warn about it.
 */

export type TravelProfile = 'driving' | 'walking';

/** A place with a stable ID, so travel times can be cached per pair of places. */
export interface RoutePoint extends LatLon {
  placeId: string;
}

export interface TravelLeg {
  durationS: number;
  distanceM: number;
  /** True when the routing service failed and this is the straight-line estimate. */
  estimated: boolean;
}

export interface RoutingProvider {
  travel(from: RoutePoint, to: RoutePoint, profile: TravelProfile): Promise<TravelLeg>;
}

/**
 * Assumptions for the estimate, not measurements (D31). Roads are longer than a straight
 * line, and city traffic is slow; the validator labels every estimated leg.
 */
export const ESTIMATE_SETTINGS = {
  detourFactor: 1.4,
  speedKmh: { driving: 25, walking: 4.5 } satisfies Record<TravelProfile, number>,
} as const;

export function estimateLeg(from: LatLon, to: LatLon, profile: TravelProfile): TravelLeg {
  const km = distanceKm(from, to) * ESTIMATE_SETTINGS.detourFactor;
  return {
    durationS: Math.round((km / ESTIMATE_SETTINGS.speedKmh[profile]) * 3600),
    distanceM: Math.round(km * 1000),
    estimated: true,
  };
}

/**
 * Wraps a routing provider: any provider failure (timeout, quota, outage) becomes an
 * estimated leg instead of an error, so planning can continue.
 */
export function withEstimateFallback(primary: RoutingProvider, logger: Logger): RoutingProvider {
  return {
    async travel(from, to, profile) {
      try {
        return await primary.travel(from, to, profile);
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        logger.warn('routing failed; using a straight-line estimate', {
          provider: error.provider,
          kind: error.kind,
          status: error.status,
        });
        return estimateLeg(from, to, profile);
      }
    },
  };
}

/** Until the openrouteservice client exists, every leg is an estimate. */
export const estimateOnlyRouting: RoutingProvider = {
  travel: (from, to, profile) => Promise.resolve(estimateLeg(from, to, profile)),
};
