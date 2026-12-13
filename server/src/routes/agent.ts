import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AgentRunner } from '../agent/runner.ts';
import type { PrismaClient } from '../db.ts';
import { multilineText } from '../http/schemas.ts';
import { parseInput } from '../http/validate.ts';
import { currentUser } from '../middleware/auth.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';

/*
 * Agent runs (PLAN.md section 11). Owners and editors start and stop runs; every member
 * can watch one. The agent's own permissions are its tool list (src/agent/tools), not these
 * routes.
 */

// The member's request. Untrusted text: it reaches the model only inside delimiters (D45).
const startRunSchema = z.strictObject({ message: multilineText(1000) });

const idParam = (value: string | string[] | undefined) => String(value);

/** Mounted at /trips/:tripId/agent. */
export function tripAgentRoutes(deps: {
  prisma: PrismaClient;
  agentRunner: AgentRunner;
  runLimiter: RequestHandler;
}): Router {
  const { prisma, agentRunner, runLimiter } = deps;
  const router = Router({ mergeParams: true });

  // 202: the run goes on in the background; its steps arrive over /trips/:id/events.
  router.post(
    '/runs',
    runLimiter,
    requireTripRole(prisma, ['owner', 'editor']),
    async (req, res) => {
      const { message } = parseInput(startRunSchema, req.body);
      const run = await agentRunner.startRun({
        tripId: tripAccessOf(req).tripId,
        userId: currentUser(req).id,
        message,
      });
      res.status(202).json({ run });
    },
  );

  return router;
}

/** Mounted at /agent/runs. */
export function agentRunRoutes(deps: { prisma: PrismaClient; agentRunner: AgentRunner }): Router {
  const { prisma, agentRunner } = deps;
  const router = Router();

  router.get('/:runId', requireTripRole(prisma, 'any-member', 'run'), async (req, res) => {
    res.json({ run: await agentRunner.getRun(idParam(req.params.runId)) });
  });

  router.post(
    '/:runId/stop',
    requireTripRole(prisma, ['owner', 'editor'], 'run'),
    async (req, res) => {
      res.json({ run: await agentRunner.stopRun(idParam(req.params.runId)) });
    },
  );

  return router;
}
