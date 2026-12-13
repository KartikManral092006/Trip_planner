import { z } from 'zod';

/*
 * Money crosses the API as a decimal string ("1500.50"), never as a JSON number, so no
 * value ever passes through a binary float. It is stored as Postgres DECIMAL(12, 2).
 */

export const moneySchema = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Use an amount like "1500" or "1500.50".');

/** Anything with toFixed, such as Prisma's Decimal. */
export function formatMoney(value: { toFixed(digits: number): string } | null): string | null {
  return value === null ? null : value.toFixed(2);
}
