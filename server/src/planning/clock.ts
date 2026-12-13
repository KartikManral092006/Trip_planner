import { z } from 'zod';

/*
 * Plan times are wall-clock times at the destination, stored as minutes after midnight
 * (D40). An item stays within one day, from 00:00 to 23:59: plans never cross midnight.
 */

const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const clockTimeSchema = z
  .string()
  .regex(CLOCK_TIME, 'Use a 24-hour time from "00:00" to "23:59", like "09:30".');

export function parseClockTime(value: string): number {
  const match = CLOCK_TIME.exec(value);
  if (!match) throw new Error(`Not a clock time: ${value}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export function formatClockTime(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** "45 min", "2 h", "1 h 05 min". Seconds are rounded up: travel is never understated. */
export function formatDuration(seconds: number): string {
  const totalMinutes = Math.ceil(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${String(minutes).padStart(2, '0')} min`;
}
