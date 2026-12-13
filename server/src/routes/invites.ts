import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { parseInput } from '../http/validate.ts';
import { currentUser, requireAuth } from '../middleware/auth.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { InviteService } from '../services/inviteService.ts';

const createInviteSchema = z.strictObject({
  // An invite can never grant ownership.
  role: z.enum(['editor', 'viewer']).default('viewer'),
  expiresInHours: z.int().min(1).max(720).default(168), // up to 30 days, default 7
  maxUses: z.int().min(1).max(50).default(10),
});

/** Mounted at /trips/:tripId/invites. Creating invites is owner-only. */
export function tripInviteRoutes(deps: {
  prisma: PrismaClient;
  inviteService: InviteService;
}): Router {
  const { prisma, inviteService } = deps;
  const router = Router({ mergeParams: true });

  router.post('/', requireTripRole(prisma, ['owner']), async (req, res) => {
    const input = parseInput(createInviteSchema, req.body ?? {});
    const invite = await inviteService.createInvite(
      tripAccessOf(req).tripId,
      currentUser(req).id,
      input,
    );
    // The token is in this response only; the server keeps just its hash.
    res.set('Cache-Control', 'no-store').status(201).json({ invite });
  });

  return router;
}

/** Mounted at /invites. Preview is public; accepting needs a session. */
export function inviteRoutes(deps: { inviteService: InviteService }): Router {
  const { inviteService } = deps;
  const router = Router();

  router.get('/:token', async (req, res) => {
    res.json({ invite: await inviteService.previewInvite(req.params.token) });
  });

  router.post('/:token/accept', requireAuth, async (req, res) => {
    const result = await inviteService.acceptInvite(req.params.token, currentUser(req).id);
    res.status(result.alreadyMember ? 200 : 201).json(result);
  });

  return router;
}
