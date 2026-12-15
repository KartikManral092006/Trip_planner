import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import type { MemberRole } from '../generated/prisma/enums.ts';
import {
  forbidden,
  planItemNotFound,
  planNotFound,
  proposalNotFound,
  runNotFound,
  tripNotFound,
  unauthenticated,
  type AppError,
} from '../http/errors.ts';

const idSchema = z.uuid();

/**
 * What the URL names: a trip directly, or a plan or plan item that belongs to one. Each
 * scope says which URL parameter holds the ID, how to find the trip, and what to answer
 * when there is nothing the user may see.
 */
const SCOPES = {
  trip: {
    param: 'tripId',
    notFound: tripNotFound,
    tripIdOf: (_prisma: PrismaClient, id: string) => Promise.resolve<string | undefined>(id),
  },
  plan: {
    param: 'planId',
    notFound: planNotFound,
    tripIdOf: async (prisma: PrismaClient, id: string) =>
      (await prisma.plan.findUnique({ where: { id }, select: { tripId: true } }))?.tripId,
  },
  planItem: {
    param: 'itemId',
    notFound: planItemNotFound,
    tripIdOf: async (prisma: PrismaClient, id: string) =>
      (
        await prisma.planItem.findUnique({
          where: { id },
          select: { plan: { select: { tripId: true } } },
        })
      )?.plan.tripId,
  },
  run: {
    param: 'runId',
    notFound: runNotFound,
    tripIdOf: async (prisma: PrismaClient, id: string) =>
      (await prisma.agentRun.findUnique({ where: { id }, select: { tripId: true } }))?.tripId,
  },
  proposal: {
    param: 'proposalId',
    notFound: proposalNotFound,
    tripIdOf: async (prisma: PrismaClient, id: string) =>
      (await prisma.proposal.findUnique({ where: { id }, select: { tripId: true } }))?.tripId,
  },
} satisfies Record<
  string,
  {
    param: string;
    notFound: () => AppError;
    tripIdOf: (prisma: PrismaClient, id: string) => Promise<string | undefined>;
  }
>;

export type AccessScope = keyof typeof SCOPES;

/**
 * Checks, on the server, that the signed-in user is a member of the trip the URL points
 * at and that their role is allowed. Every trip route uses it (PLAN.md rule 15). The URL
 * names the trip (`:tripId`), or a plan (`:planId`), plan item (`:itemId`), agent run
 * (`:runId`) or proposal (`:proposalId`) of it.
 *
 * - Not a member, or the trip, plan or item does not exist: 404 (the same answer, so
 *   IDs cannot be probed).
 * - A member whose role is not allowed: 403.
 */
export function requireTripRole(
  prisma: PrismaClient,
  allowedRoles: readonly MemberRole[] | 'any-member',
  scope: AccessScope = 'trip',
): RequestHandler {
  const { param, notFound, tripIdOf } = SCOPES[scope];
  return async (req, _res, next) => {
    if (!req.user) return next(unauthenticated());

    const parsed = idSchema.safeParse(req.params[param]);
    if (!parsed.success) return next(notFound());
    const tripId = await tripIdOf(prisma, parsed.data);
    if (tripId === undefined) return next(notFound());

    const membership = await prisma.tripMember.findUnique({
      where: { tripId_userId: { tripId, userId: req.user.id } },
      select: { role: true },
    });
    if (!membership) return next(notFound());

    if (allowedRoles !== 'any-member' && !allowedRoles.includes(membership.role)) {
      return next(forbidden());
    }

    req.tripAccess = { tripId, role: membership.role };
    next();
  };
}

/** The checked trip and role, for handlers mounted after requireTripRole. */
export function tripAccessOf(req: Request): NonNullable<Request['tripAccess']> {
  if (!req.tripAccess) throw new Error('requireTripRole must run before this handler');
  return req.tripAccess;
}
