import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { parseInput } from '../http/validate.ts';
import { currentUser } from '../middleware/auth.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { ProposalService } from '../services/proposalService.ts';

/*
 * Proposal routes (PLAN.md section 11). Only the agent creates proposals
 * (propose_options); every member votes, viewers included (D20), and only the owner
 * closes a vote (D76).
 */

const voteSchema = z.strictObject({ optionId: z.uuid() });

const idParam = (value: string | string[] | undefined) => String(value);

/** Mounted at /trips/:tripId/proposals. */
export function tripProposalRoutes(deps: {
  prisma: PrismaClient;
  proposalService: ProposalService;
}): Router {
  const { prisma, proposalService } = deps;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), async (req, res) => {
    const { tripId } = tripAccessOf(req);
    res.json({ proposals: await proposalService.listProposals(tripId, currentUser(req).id) });
  });

  return router;
}

/** Mounted at /proposals. */
export function proposalRoutes(deps: {
  prisma: PrismaClient;
  proposalService: ProposalService;
}): Router {
  const { prisma, proposalService } = deps;
  const router = Router();

  router.post(
    '/:proposalId/vote',
    requireTripRole(prisma, 'any-member', 'proposal'),
    async (req, res) => {
      const { optionId } = parseInput(voteSchema, req.body);
      res.json({
        proposal: await proposalService.vote(
          idParam(req.params.proposalId),
          currentUser(req).id,
          optionId,
        ),
      });
    },
  );

  router.post(
    '/:proposalId/close',
    requireTripRole(prisma, ['owner'], 'proposal'),
    async (req, res) => {
      res.json({
        proposal: await proposalService.closeProposal(
          idParam(req.params.proposalId),
          currentUser(req).id,
        ),
      });
    },
  );

  return router;
}
