import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { parseInput } from '../http/validate.ts';
import { currencySchema, notEmpty, plainText } from '../http/schemas.ts';
import { currentUser } from '../middleware/auth.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { AgentRunner } from '../agent/runner.ts';
import type { TripService } from '../services/tripService.ts';

const createTripSchema = z.strictObject({
  title: plainText(100),
  destination: plainText(200),
  // The ref of one candidate from an earlier 409 DESTINATION_AMBIGUOUS answer.
  destinationRef: z
    .string()
    .regex(/^nominatim:[NWR]\d{1,19}$/, 'Use a ref from the list of candidates.')
    .optional(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  currency: currencySchema.default('INR'),
});

// The destination cannot change after creation: everything planned later depends on it.
const updateTripSchema = z
  .strictObject({
    title: plainText(100).optional(),
    startDate: z.iso.date().optional(),
    endDate: z.iso.date().optional(),
    currency: currencySchema.optional(),
  })
  .refine(notEmpty, 'Send at least one field to change.');

export function tripRoutes(deps: {
  prisma: PrismaClient;
  tripService: TripService;
  agentRunner: Pick<AgentRunner, 'stopDeletedTripRuns'>;
}): Router {
  const { prisma, tripService, agentRunner } = deps;
  const router = Router();

  router.post('/', async (req, res) => {
    const input = parseInput(createTripSchema, req.body);
    const trip = await tripService.createTrip(currentUser(req).id, input);
    res.status(201).json({ trip });
  });

  router.get('/', async (req, res) => {
    res.json({ trips: await tripService.listTrips(currentUser(req).id) });
  });

  router.get('/:tripId', requireTripRole(prisma, 'any-member'), async (req, res) => {
    const { tripId, role } = tripAccessOf(req);
    res.json({ trip: await tripService.getTrip(tripId, role) });
  });

  router.patch('/:tripId', requireTripRole(prisma, ['owner']), async (req, res) => {
    const patch = parseInput(updateTripSchema, req.body);
    const { tripId, role } = tripAccessOf(req);
    res.json({ trip: await tripService.updateTrip(tripId, role, patch) });
  });

  router.delete('/:tripId', requireTripRole(prisma, ['owner']), async (req, res) => {
    const { tripId } = tripAccessOf(req);
    await tripService.deleteTrip(tripId);
    await agentRunner.stopDeletedTripRuns([tripId]);
    res.status(204).end();
  });

  return router;
}
