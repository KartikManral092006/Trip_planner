import type {
  RoutePoint,
  RoutingProvider,
  TravelLeg,
  TravelProfile,
} from '../providers/routing.ts';

/*
 * Travel legs between consecutive items of each day (PLAN.md section 7, plan_legs).
 * There is no leg between days: where the group sleeps is not part of the plan.
 */

export interface LegStop {
  /** Any key that identifies the item until it has a database ID. */
  key: string;
  dayNo: number;
  position: number;
  place: RoutePoint;
  /** How the group gets here from the previous item; absent on a day's first item (D38). */
  travelFromPrevious?: TravelProfile | undefined;
}

export interface ComputedLeg extends TravelLeg {
  fromKey: string;
  toKey: string;
  profile: TravelProfile;
}

/** Pairs of consecutive stops within each day, in day and position order. */
export function consecutiveStops(stops: readonly LegStop[]): [LegStop, LegStop][] {
  const sorted = [...stops].sort((a, b) => a.dayNo - b.dayNo || a.position - b.position);
  return sorted.flatMap((to, index) => {
    const from = sorted[index - 1];
    return from && from.dayNo === to.dayNo ? [[from, to] as [LegStop, LegStop]] : [];
  });
}

/**
 * Looks up every leg, one at a time. Sequential on purpose: the routing limiter spaces
 * requests anyway, and firing them all at once would queue the later ones past the
 * limiter's 30 s wait, turning them into estimates even when the service works (D42).
 * A failed lookup is already an estimate (withEstimateFallback), so this never fails
 * because of the routing service.
 */
export async function computeLegs(
  stops: readonly LegStop[],
  routing: RoutingProvider,
): Promise<ComputedLeg[]> {
  const legs: ComputedLeg[] = [];
  for (const [from, to] of consecutiveStops(stops)) {
    const profile = to.travelFromPrevious;
    if (profile === undefined) {
      throw new Error(`Day ${to.dayNo}, item ${to.position} has no travel mode`);
    }
    const leg = await routing.travel(from.place, to.place, profile);
    legs.push({ ...leg, fromKey: from.key, toKey: to.key, profile });
  }
  return legs;
}
