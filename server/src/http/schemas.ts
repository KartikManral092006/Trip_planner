import { z } from 'zod';

/*
 * Small building blocks shared by the route schemas.
 */

/**
 * Short user-visible text such as a title or a name: trimmed, not empty, bounded, and
 * without control characters (newlines, NUL, terminal escapes). It is still untrusted
 * text; the frontend renders it as text, never as HTML.
 */
export const plainText = (maxLength: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine((value) => !/\p{Cc}/u.test(value), 'Must not contain control characters.');

/**
 * Longer text that may span lines, such as a message to the agent: like plainText, but
 * newlines (and tabs) are allowed. Other control characters are refused.
 */
export const multilineText = (maxLength: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine((value) => !/[\p{Cc}--[\n\r\t]]/v.test(value), 'Must not contain control characters.');

/** Currency codes the runtime knows from ISO 4217, such as "INR" or "JPY". */
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

export const currencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Use a three-letter currency code such as "INR".')
  .refine((code) => KNOWN_CURRENCIES.has(code), 'Unknown currency code.');

/** A PATCH body must change something. */
export const notEmpty = (value: object) => Object.keys(value).length > 0;
