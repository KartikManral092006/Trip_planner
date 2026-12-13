import { Router } from 'express';
import type { PrismaClient } from '../db.ts';

/** Liveness plus a database round trip. Public, and mounted before the rate limiter. */
export function healthRoutes(deps: { prisma: PrismaClient }): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    try {
      await deps.prisma.$queryRaw`SELECT 1`;
      res.json({ status: 'ok' });
    } catch {
      res
        .status(503)
        .json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'Database unavailable.' } });
    }
  });

  return router;
}
