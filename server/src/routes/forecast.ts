import { Router } from 'express';
import type { PrismaClient } from '../db.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';
import type { ForecastService } from '../services/forecastService.ts';

/**
 * Mounted at /trips/:tripId/forecast. Any member sees the weather for each day of the
 * trip (D70). Not in PLAN.md section 11's list: the Plan tab needs weather per day.
 */
export function forecastRoutes(deps: {
  prisma: PrismaClient;
  forecastService: ForecastService;
}): Router {
  const { prisma, forecastService } = deps;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), async (req, res) => {
    res.json({ days: await forecastService.tripForecast(tripAccessOf(req).tripId) });
  });

  return router;
}
