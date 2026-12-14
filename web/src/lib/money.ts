/*
 * Amounts as the API takes them: a decimal string with up to 10 digits and 2 decimals
 * ("1500" or "1500.50"; moneySchema in server/src/domain/money.ts). They stay strings in
 * the browser too, so no amount passes through a binary float.
 */

const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export const MONEY_HINT_EXAMPLE = '15000 or 15000.50';

/**
 * Reads an amount someone typed. Spaces and the commas of "1,50,000" or "150,000" are
 * dropped; an empty field means "no amount". Returns the API's string, or the problem.
 */
export function parseMoneyInput(
  text: string,
): { ok: true; value: string | null } | { ok: false; error: string } {
  const cleaned = text.replace(/[\s,]/g, '');
  if (cleaned === '') return { ok: true, value: null };
  if (!MONEY.test(cleaned)) {
    return { ok: false, error: `Enter an amount in numbers, such as ${MONEY_HINT_EXAMPLE}.` };
  }
  return { ok: true, value: cleaned };
}

/**
 * "₹15,000" or "₹1,500.50" (whole amounts without ".00"). One locale for everyone, as for
 * dates. Intl formats the decimal string exactly, without turning it into a float.
 */
export function formatMoney(amount: string, currency: string): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    trailingZeroDisplay: 'stripIfInteger',
  }).format(amount as `${number}`);
}

/** The amount as it goes back into an input: "1500.50" stays, "1500.00" becomes "1500". */
export function moneyInputValue(amount: string | null): string {
  if (amount === null) return '';
  return amount.endsWith('.00') ? amount.slice(0, -3) : amount;
}
