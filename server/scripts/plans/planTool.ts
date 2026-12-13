import type { PrismaClient } from '../../src/db.ts';
import { distanceKm, searchBox } from '../../src/domain/geo.ts';
import { draftPlanSchema, type DraftPlan } from '../../src/planning/draftPlan.ts';
import type { StoredReport } from '../../src/planning/report.ts';
import { MIN_SEARCH_BOX_KM } from '../../src/services/placeService.ts';

/*
 * The logic behind the development-only plan script (scripts/plans/plan.ts), kept apart
 * so tests can use it without a terminal.
 */

/** Place names are untrusted map data: never let them send control codes to a terminal. */
export const printable = (text: string) => text.replace(/\p{Cc}/gu, '?');

export interface StoredPlace {
  id: string;
  name: string;
  category: string;
  km: number;
}

/**
 * Places already stored inside the trip's search box (the box searches use), nearest
 * first. Reads the database only: listing them sends no request to Nominatim.
 */
export async function listTripPlaces(prisma: PrismaClient, tripId: string): Promise<StoredPlace[]> {
  const trip = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
  const box = searchBox(
    {
      south: trip.destBboxSouth,
      west: trip.destBboxWest,
      north: trip.destBboxNorth,
      east: trip.destBboxEast,
    },
    MIN_SEARCH_BOX_KM,
  );
  const places = await prisma.place.findMany({
    where: {
      lat: { gte: box.south, lte: box.north },
      lon: { gte: box.west, lte: box.east },
    },
  });
  const centre = { lat: trip.destLat, lon: trip.destLon };
  return places
    .map((place) => ({
      id: place.id,
      name: place.name,
      category: place.category,
      km: Math.round(distanceKm(centre, place) * 10) / 10,
    }))
    .sort((a, b) => a.km - b.km);
}

/** Parses a plan file, or returns the problems in it, one per line. */
export function readDraftFile(text: string): { draft: DraftPlan } | { problems: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { problems: ['The file is not valid JSON.'] };
  }
  const parsed = draftPlanSchema.safeParse(json);
  if (parsed.success) return { draft: parsed.data };
  return {
    problems: parsed.error.issues.map(
      (issue) => `${issue.path.map(String).join('.') || '(file)'}: ${issue.message}`,
    ),
  };
}

/** The report as lines of text for the terminal. */
export function describeReport(report: StoredReport): string[] {
  const issues = (title: string, list: StoredReport['errors' | 'warnings']) =>
    list.length === 0
      ? [`${title}: none`]
      : [
          `${title} (${list.length}):`,
          ...list.map((i) => `  - [${i.rule}] ${printable(i.message)}`),
        ];
  const { totals } = report;
  const total = `${totals.isLowerBound ? 'at least ' : ''}${totals.totalPerPerson} ${totals.currency}`;
  const budget =
    totals.lowestMemberBudget === null
      ? 'no member has entered a budget'
      : `lowest member budget ${totals.lowestMemberBudget} ${totals.currency}`;
  return [
    ...issues('Errors', report.errors),
    ...issues('Warnings', report.warnings),
    `Cost per person: ${total}; ${budget}.`,
  ];
}
