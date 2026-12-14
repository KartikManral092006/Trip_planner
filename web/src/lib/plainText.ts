/**
 * The browser's copy of the API's plainText(max) rule (server/src/http/schemas.ts): trimmed,
 * not empty, at most `maxLength` UTF-16 units (as Zod's .max counts), no control characters.
 * Returns the problem to show, or undefined.
 */
export function plainTextProblem(
  value: string,
  maxLength: number,
  emptyMessage: string,
): string | undefined {
  const text = value.trim();
  if (text === '') return emptyMessage;
  if (text.length > maxLength) return `Use at most ${maxLength} characters.`;
  if (/\p{Cc}/u.test(text)) return 'Use letters, numbers and punctuation only.';
  return undefined;
}

/**
 * The browser's copy of the API's multilineText(max) rule: like plainText, but line breaks
 * and tabs are allowed.
 */
export function multilineTextProblem(
  value: string,
  maxLength: number,
  emptyMessage: string,
): string | undefined {
  const text = value.trim();
  if (text === '') return emptyMessage;
  if (text.length > maxLength) {
    return `Use at most ${maxLength.toLocaleString('en-IN')} characters (this has ${text.length.toLocaleString('en-IN')}).`;
  }
  if (/(?![\n\r\t])\p{Cc}/u.test(text)) return 'Use letters, numbers and punctuation only.';
  return undefined;
}
