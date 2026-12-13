import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { moneySchema } from '../domain/money.ts';
import { notEmpty, plainText } from '../http/schemas.ts';
import { parseInput } from '../http/validate.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { PlanService } from '../services/planService.ts';

/*
 * Plan routes (PLAN.md section 11). There is deliberately no route that creates a plan:
 * the agent does that in Phase 4, and until then the development script does (D43).
 */

// A cost is a member's per-person estimate (PLAN.md section 1: no live prices).
const updateItemSchema = z
  .strictObject({
    costPerPerson: moneySchema.nullable().optional(),
    notes: plainText(500).nullable().optional(),
  })
  .refine(notEmpty, 'Send costPerPerson or notes.');

const idParam = (value: string | string[] | undefined) => String(value);

/** Mounted at /trips/:tripId/plans. */
export function tripPlanRoutes(deps: { prisma: PrismaClient; planService: PlanService }): Router {
  const { prisma, planService } = deps;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), async (req, res) => {
    res.json({ plans: await planService.listPlans(tripAccessOf(req).tripId) });
  });

  return router;
}

/** Mounted at /plans. */
export function planRoutes(deps: { prisma: PrismaClient; planService: PlanService }): Router {
  const { prisma, planService } = deps;
  const router = Router();

  router.get('/:planId', requireTripRole(prisma, 'any-member', 'plan'), async (req, res) => {
    res.json({ plan: await planService.getPlan(idParam(req.params.planId)) });
  });

  // Only the owner accepts a plan (PLAN.md section 11); the agent has no tool for it.
  router.post('/:planId/accept', requireTripRole(prisma, ['owner'], 'plan'), async (req, res) => {
    res.json({ plan: await planService.acceptPlan(idParam(req.params.planId)) });
  });

  return router;
}

/** Mounted at /plan-items. Owners and editors edit item costs and notes. */
export function planItemRoutes(deps: { prisma: PrismaClient; planService: PlanService }): Router {
  const { prisma, planService } = deps;
  const router = Router();

  router.patch(
    '/:itemId',
    requireTripRole(prisma, ['owner', 'editor'], 'planItem'),
    async (req, res) => {
      const patch = parseInput(updateItemSchema, req.body);
      res.json({ plan: await planService.updateItem(idParam(req.params.itemId), patch) });
    },
  );

  return router;
}
