import { Router } from 'express';
import type { PrismaClient } from '../db.ts';
import type { EventBus, TripEvent } from '../events/bus.ts';
import type { Logger } from '../lib/logger.ts';
import { currentUser } from '../middleware/auth.ts';
import { requireTripRole, tripAccessOf } from '../middleware/tripAccess.ts';

/*
 * Live updates for one trip as server-sent events (PLAN.md section 11).
 *
 * - Membership is checked when the stream opens, and again with every heartbeat, so a
 *   removed member stops receiving events within one heartbeat (D49).
 * - A comment line every 25 s keeps proxies from closing an idle connection.
 * - Events carry IDs and statuses only; the page fetches details through normal routes.
 */

export const HEARTBEAT_MS = 25_000;

/** One event in the SSE wire format. JSON never contains a raw newline, so `data` is one line. */
export const formatEvent = (event: TripEvent) =>
  `event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;

/** Mounted at /trips/:tripId/events. */
export function eventRoutes(deps: {
  prisma: PrismaClient;
  events: EventBus;
  logger: Logger;
  heartbeatMs?: number;
}): Router {
  const { prisma, events, logger } = deps;
  const heartbeatMs = deps.heartbeatMs ?? HEARTBEAT_MS;
  const router = Router({ mergeParams: true });

  router.get('/', requireTripRole(prisma, 'any-member'), (req, res) => {
    const { tripId } = tripAccessOf(req);
    const userId = currentUser(req).id;

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      // Tells nginx-style proxies not to buffer the stream.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // How long a browser waits before reconnecting; the web app adds its own backoff.
    res.write('retry: 5000\n\n');

    let closed = false;
    const unsubscribe = events.subscribe(tripId, (event) => {
      if (!closed) res.write(formatEvent(event));
    });

    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      stopOnShutdown();
      res.end();
    };

    const heartbeat = setInterval(() => {
      prisma.tripMember
        .findUnique({ where: { tripId_userId: { tripId, userId } }, select: { role: true } })
        .then((membership) => {
          if (!membership) close();
          else if (!closed) res.write(': heartbeat\n\n');
        })
        .catch((error: unknown) => {
          logger.warn('event stream membership check failed', {
            error: error instanceof Error ? error.name : String(error),
          });
          close();
        });
    }, heartbeatMs);

    const stopOnShutdown = events.onClose(close);
    req.on('close', close);
  });

  return router;
}
