import type { Request, RequestHandler } from 'express';
import type { SessionService } from '../auth/sessions.ts';
import type { PrismaClient } from '../db.ts';
import { unauthenticated } from '../http/errors.ts';

/**
 * Reads the session cookie and, if it is valid and the user still exists, sets req.user.
 * It never rejects a request itself; requireAuth does that for protected routes.
 * Re-loading the user on every request means a deleted account loses access at once.
 */
export function authenticate(deps: {
  prisma: PrismaClient;
  sessions: SessionService;
}): RequestHandler {
  return async (req, _res, next) => {
    // cookie-parser types req.cookies as `any`; treat every value as unknown input.
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const token = cookies?.[deps.sessions.cookieName];
    if (typeof token === 'string' && token !== '') {
      const userId = await deps.sessions.verify(token);
      if (userId) {
        const user = await deps.prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, email: true, displayName: true },
        });
        if (user) req.user = user;
      }
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  next(req.user ? undefined : unauthenticated());
};

/** The signed-in user, for handlers mounted after requireAuth. */
export function currentUser(req: Request): NonNullable<Request['user']> {
  if (!req.user) throw unauthenticated();
  return req.user;
}
