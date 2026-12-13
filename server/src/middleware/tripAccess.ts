import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import type { MemberRole } from '../generated/prisma/enums.ts';
import { forbidden, tripNotFound, unauthenticated } from '../http/errors.ts';

const tripIdSchema = z.uuid();

/**
 * Checks, on the server, that the signed-in user is a member of the trip in the URL
 * (`:tripId`) and that their role is allowed. Every trip route uses it (PLAN.md rule 15).
 *
 * - Not a member, or the trip does not exist: 404 (the same answer, so trip IDs
 *   cannot be probed).
 * - A member whose role is not allowed: 403.
 */
export function requireTripRole(
  prisma: PrismaClient,
  allowedRoles: readonly MemberRole[] | 'any-member',
): RequestHandler {
  return async (req, _res, next) => {
    if (!req.user) return next(unauthenticated());

    const parsed = tripIdSchema.safeParse(req.params.tripId);
    if (!parsed.success) return next(tripNotFound());

    const membership = await prisma.tripMember.findUnique({
      where: { tripId_userId: { tripId: parsed.data, userId: req.user.id } },
      select: { role: true },
    });
    if (!membership) return next(tripNotFound());

    if (allowedRoles !== 'any-member' && !allowedRoles.includes(membership.role)) {
      return next(forbidden());
    }

    req.tripAccess = { tripId: parsed.data, role: membership.role };
    next();
  };
}

/** The checked trip and role, for handlers mounted after requireTripRole. */
export function tripAccessOf(req: Request): NonNullable<Request['tripAccess']> {
  if (!req.tripAccess) throw new Error('requireTripRole must run before this handler');
  return req.tripAccess;
}
