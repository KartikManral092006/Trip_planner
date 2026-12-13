import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { moneySchema } from '../domain/money.ts';
import { parseInput } from '../http/validate.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { BudgetService } from '../services/budgetService.ts';

// Per person per day. A missing or null category is cleared (PUT replaces the set).
const amount = moneySchema.nullable().optional();
const replaceBudgetsSchema = z.strictObject({
  stay: amount,
  food: amount,
  local_transport: amount,
  other: amount,
});

/** Mounted at /trips/:tripId/category-budgets. */
export function budgetRoutes(deps: { prisma: PrismaClient; budgetService: BudgetService }): Router {
  const { prisma, budgetService } = deps;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), async (req, res) => {
    res.json({ budgets: await budgetService.getBudgets(tripAccessOf(req).tripId) });
  });

  router.put('/', requireTripRole(prisma, ['owner']), async (req, res) => {
    const budgets = parseInput(replaceBudgetsSchema, req.body);
    res.json({ budgets: await budgetService.replaceBudgets(tripAccessOf(req).tripId, budgets) });
  });

  return router;
}
