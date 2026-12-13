import type { BudgetCategory } from '../generated/prisma/enums.ts';

/*
 * Budget totals for validator rule 6 (PLAN.md section 8). Pure.
 *
 * Amounts arrive as decimal strings with at most two decimals ("1500.50"), the way the
 * API and the database hold money. Every sum runs on whole minor units (paise, cents) as
 * integers, so no amount passes through a binary fraction: 0.1 + 0.2 is exactly 0.30
 * here. The largest DECIMAL(12,2) value times 30 days is far below 2^53, so integers are
 * exact.
 */

const MONEY = /^(\d+)(?:\.(\d{1,2}))?$/;

export function toMinorUnits(amount: string): number {
  const match = MONEY.exec(amount);
  if (!match) throw new Error(`Not a money amount: ${amount}`);
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function fromMinorUnits(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error(`Not a money amount: ${minor}`);
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

export interface BudgetFacts {
  currency: string;
  tripDays: number;
  /** Per person per day, for the categories the group has set (unset ones count as 0). */
  categoryBudgets: Partial<Record<BudgetCategory, string>>;
  /** Per person, one entry per plan item; null when nobody has entered a cost. */
  itemCosts: readonly (string | null)[];
  /** Each member's budget for the whole trip; null when they have not entered one. */
  memberBudgets: readonly (string | null)[];
}

export interface PlanTotals {
  currency: string;
  tripDays: number;
  /** Per person: trip days × the sum of the category budgets. */
  categoriesPerPerson: string;
  /** Per person: the sum of the item costs entered so far. */
  knownItemCostsPerPerson: string;
  totalPerPerson: string;
  /** Some items have no cost yet, so the real total can only be higher. */
  isLowerBound: boolean;
  /** The lowest budget among the members who entered one; null if nobody has. */
  lowestMemberBudget: string | null;
  /** Null when no member has entered a budget: there is nothing to compare against. */
  withinBudget: boolean | null;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function computeTotals(facts: BudgetFacts): PlanTotals {
  const perDay = sum(
    Object.values(facts.categoryBudgets).flatMap((amount) =>
      amount === undefined ? [] : [toMinorUnits(amount)],
    ),
  );
  const categories = perDay * facts.tripDays;
  const known = facts.itemCosts.filter((cost): cost is string => cost !== null);
  const itemCosts = sum(known.map(toMinorUnits));
  const total = categories + itemCosts;

  const budgets = facts.memberBudgets
    .filter((budget): budget is string => budget !== null)
    .map(toMinorUnits);
  const lowest = budgets.length === 0 ? null : Math.min(...budgets);

  return {
    currency: facts.currency,
    tripDays: facts.tripDays,
    categoriesPerPerson: fromMinorUnits(categories),
    knownItemCostsPerPerson: fromMinorUnits(itemCosts),
    totalPerPerson: fromMinorUnits(total),
    isLowerBound: known.length < facts.itemCosts.length,
    lowestMemberBudget: lowest === null ? null : fromMinorUnits(lowest),
    // Equal to the budget is within it: only going over is an error.
    withinBudget: lowest === null ? null : total <= lowest,
  };
}
