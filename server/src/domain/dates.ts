/*
 * Trip dates are calendar dates with no time zone ("2027-01-15"). They are stored as
 * Postgres DATE and handled in code as Date objects at UTC midnight, so arithmetic never
 * shifts a date across a time-zone boundary.
 */

export const MAX_TRIP_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function parseDateOnly(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}

export function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The date `days` calendar days later (or earlier, when negative). */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Number of calendar days covered, counting both ends: 15th to 17th is 3 days. */
export function tripLengthDays(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1;
}

export function findTripDatesProblem(start: Date, end: Date): string | undefined {
  if (end < start) return 'endDate must be on or after startDate.';
  if (tripLengthDays(start, end) > MAX_TRIP_DAYS) {
    return `A trip can be at most ${MAX_TRIP_DAYS} days long.`;
  }
  return undefined;
}
