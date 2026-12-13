import type { Pace } from '../generated/prisma/enums.ts';

/*
 * Every threshold the plan validator uses, in one place (PLAN.md section 8). Tests pass
 * their own settings to check each boundary.
 */

export interface ValidationSettings {
  /** Rule 1: an item's place may be at most this far from the destination centre. */
  maxDistanceKm: number;
  /** Rule 4: minutes added to every travel time between two items. */
  travelBufferMin: number;
  /** Rule 5: hours of activities plus travel allowed in one day, by pace (D37). */
  paceLimitHours: Record<Pace, number>;
  /** Warning 1: an outdoor item on a day with at least this chance of rain. */
  rainProbabilityPct: number;
}

export const VALIDATION_SETTINGS: ValidationSettings = {
  maxDistanceKm: 60,
  travelBufferMin: 10,
  paceLimitHours: { relaxed: 6, normal: 8, packed: 10 },
  rainProbabilityPct: 60,
};
