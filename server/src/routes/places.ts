import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import { parseInput } from '../http/validate.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import { PLACE_CATEGORIES } from '../providers/places.ts';
import type { PlaceService } from '../services/placeService.ts';

const searchQuerySchema = z
  .strictObject({
    // A place name. Untrusted text: it goes to Nominatim as a query and is never logged.
    q: z
      .string()
      .trim()
      .min(2)
      .max(100)
      .refine((value) => !/\p{Cc}/u.test(value), 'Must not contain control characters.')
      .optional(),
    category: z.enum(PLACE_CATEGORIES).optional(),
  })
  .refine(
    (input) => (input.q === undefined) !== (input.category === undefined),
    'Send either q (a place name) or category, but not both.',
  );

/**
 * Mounted at /trips/:tripId/places. Searching costs a request to a rate-limited free
 * service, so it has its own per-IP limit, and the web app searches only when the user
 * submits (never per keystroke, as Nominatim's policy requires).
 */
export function placeRoutes(deps: {
  prisma: PrismaClient;
  placeService: PlaceService;
  searchLimiter: RequestHandler;
}): Router {
  const { prisma, placeService, searchLimiter } = deps;
  const router = Router({ mergeParams: true });

  router.get('/search', searchLimiter, requireTripRole(prisma, 'any-member'), async (req, res) => {
    const input = parseInput(searchQuerySchema, req.query);
    res.json({ places: await placeService.searchPlaces(tripAccessOf(req).tripId, input) });
  });

  return router;
}
