import type { PrismaClient } from '../db.ts';
import { formatMoney } from '../domain/money.ts';
import type { BudgetCategory } from '../generated/prisma/enums.ts';
import type { PlanService } from './planService.ts';

export const BUDGET_CATEGORIES = ['stay', 'food', 'local_transport', 'other'] as const;

/** Per person per day, as a decimal string; null when the group has not set it. */
export type CategoryBudgets = Record<BudgetCategory, string | null>;

export function createBudgetService(deps: {
  prisma: PrismaClient;
  plans: Pick<PlanService, 'revalidateTrip'>;
}) {
  const { prisma, plans } = deps;

  async function getBudgets(tripId: string): Promise<CategoryBudgets> {
    const rows = await prisma.categoryBudget.findMany({ where: { tripId } });
    const budgets: CategoryBudgets = { stay: null, food: null, local_transport: null, other: null };
    for (const row of rows) budgets[row.category] = formatMoney(row.amountPerPersonPerDay);
    return budgets;
  }

  /**
   * PUT semantics: the request is the complete new set. A category that is missing or
   * null is cleared. Both statements run in one transaction.
   */
  async function replaceBudgets(
    tripId: string,
    budgets: Partial<Record<BudgetCategory, string | null>>,
  ): Promise<CategoryBudgets> {
    const rows = BUDGET_CATEGORIES.flatMap((category) => {
      const amount = budgets[category];
      return amount === undefined || amount === null
        ? []
        : [{ tripId, category, amountPerPersonPerDay: amount }];
    });
    await prisma.$transaction([
      prisma.categoryBudget.deleteMany({ where: { tripId } }),
      prisma.categoryBudget.createMany({ data: rows }),
    ]);
    await plans.revalidateTrip(tripId);
    return getBudgets(tripId);
  }

  return { getBudgets, replaceBudgets };
}

export type BudgetService = ReturnType<typeof createBudgetService>;
