/*
 * Trip dates are calendar dates with no time zone ("2027-01-15"), as in the API
 * (server/src/domain/dates.ts). They are read and shown at UTC midnight, so a date never
 * moves by a day in a time zone behind or ahead of UTC.
 */

/** The longest trip the API accepts (MAX_TRIP_DAYS in server/src/domain/dates.ts). */
export const MAX_TRIP_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const toUtc = (date: string) => new Date(`${date}T00:00:00.000Z`);

/** True for a real calendar date written as YYYY-MM-DD ("2027-02-30" is not one). */
export function isDateOnly(value: string): boolean {
  if (!DATE_ONLY.test(value)) return false;
  const date = toUtc(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Days covered, counting both ends: the 15th to the 17th is 3 days. */
export function tripLengthDays(startDate: string, endDate: string): number {
  return Math.round((toUtc(endDate).getTime() - toUtc(startDate).getTime()) / DAY_MS) + 1;
}

/** Today's date where the person is, as YYYY-MM-DD. */
export function todayLocal(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// One fixed locale, so dates read the same for every member of a group (and in tests).
const DATE_FORMAT = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "15–17 Jan 2027", "30 Jan – 2 Feb 2027", or "15 Jan 2027" for a one-day trip. */
export function formatTripDates(startDate: string, endDate: string): string {
  return DATE_FORMAT.formatRange(toUtc(startDate), toUtc(endDate));
}

/** "1 day", "3 days". */
export function formatDayCount(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}
