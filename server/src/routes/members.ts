import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { INTERESTS } from '../domain/interests.ts';
import { moneySchema } from '../domain/money.ts';
import { AppError } from '../http/errors.ts';
import { parseInput } from '../http/validate.ts';
import { notEmpty } from '../http/schemas.ts';
import { currentUser } from '../middleware/auth.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { MemberService } from '../services/memberService.ts';

const updateMeSchema = z
  .strictObject({
    // null clears the budget.
    budgetPerPerson: moneySchema.nullable().optional(),
    interests: z.array(z.enum(INTERESTS)).max(INTERESTS.length).optional(),
    pace: z.enum(['relaxed', 'normal', 'packed']).optional(),
  })
  .refine(notEmpty, 'Send at least one field to change.');

const memberIdSchema = z.union([z.literal('me'), z.uuid()]);

/** Mounted at /trips/:tripId/members. */
export function memberRoutes(deps: { prisma: PrismaClient; memberService: MemberService }): Router {
  const { prisma, memberService } = deps;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), async (req, res) => {
    const members = await memberService.listMembers(tripAccessOf(req).tripId, currentUser(req).id);
    res.json({ members });
  });

  router.patch('/me', requireTripRole(prisma, 'any-member'), async (req, res) => {
    const patch = parseInput(updateMeSchema, req.body);
    const member = await memberService.updateMyMembership(
      tripAccessOf(req).tripId,
      currentUser(req).id,
      patch,
    );
    res.json({ member });
  });

  // Who may remove whom is decided in the service: the owner removes others, anyone
  // else may only remove themselves.
  router.delete('/:userId', requireTripRole(prisma, 'any-member'), async (req, res) => {
    const parsed = memberIdSchema.safeParse(req.params.userId);
    if (!parsed.success) throw new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');

    const { tripId, role } = tripAccessOf(req);
    const userId = currentUser(req).id;
    const target = parsed.data === 'me' ? userId : parsed.data;
    await memberService.removeMember(tripId, { userId, role }, target);
    res.status(204).end();
  });

  return router;
}
