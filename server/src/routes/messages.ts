import { Router } from 'express';
import type { PrismaClient } from '../db.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { MessageService } from '../services/messageService.ts';

/** Mounted at /trips/:tripId/messages. Any member reads the trip's conversation. */
export function messageRoutes(deps: {
  prisma: PrismaClient;
  messageService: MessageService;
}): Router {
  const { prisma, messageService } = deps;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), async (req, res) => {
    res.json({ messages: await messageService.listMessages(tripAccessOf(req).tripId) });
  });

  return router;
}
