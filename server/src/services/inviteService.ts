import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '../db.ts';
import { formatDateOnly } from '../domain/dates.ts';
import { noEvents, type EventBus } from '../events/bus.ts';
import { Prisma } from '../generated/prisma/client.ts';
import type { MemberRole } from '../generated/prisma/enums.ts';
import { AppError } from '../http/errors.ts';
import type { PlanService } from './planService.ts';

/*
 * Invite links. The token is 32 random bytes (256 bits), shown once when the invite is
 * created. Only its SHA-256 hash is stored, so a database leak does not leak usable
 * links. A fast hash is enough here: unlike passwords, the token is random and far too
 * long to guess.
 */

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes in base64url, no padding

export const hashInviteToken = (token: string) => createHash('sha256').update(token).digest('hex');

const inviteNotFound = () => new AppError(404, 'INVITE_NOT_FOUND', 'Invite not found.');
const inviteExpired = () => new AppError(410, 'INVITE_EXPIRED', 'This invite has expired.');
const inviteUsedUp = () =>
  new AppError(410, 'INVITE_USED_UP', 'This invite has been used the maximum number of times.');

export interface CreatedInvite {
  token: string;
  url: string;
  role: MemberRole;
  expiresAt: string;
  maxUses: number;
}

export interface AcceptResult {
  tripId: string;
  role: MemberRole;
  alreadyMember: boolean;
}

export function createInviteService(deps: {
  prisma: PrismaClient;
  appOrigin: string;
  /** Tells the trip's open pages when someone joins. */
  events?: Pick<EventBus, 'publish'>;
  plans: Pick<PlanService, 'revalidateTrip'>;
}) {
  const { prisma, appOrigin, plans } = deps;
  const events = deps.events ?? noEvents;

  function tokenHashOrThrow(token: string): string {
    // A malformed token cannot match anything; skip the database.
    if (!TOKEN_PATTERN.test(token)) throw inviteNotFound();
    return hashInviteToken(token);
  }

  async function createInvite(
    tripId: string,
    createdById: string,
    input: { role: 'editor' | 'viewer'; expiresInHours: number; maxUses: number },
  ): Promise<CreatedInvite> {
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    const invite = await prisma.invite.create({
      data: {
        tripId,
        createdById,
        tokenHash: hashInviteToken(token),
        role: input.role,
        expiresAt: new Date(Date.now() + input.expiresInHours * 60 * 60 * 1000),
        maxUses: input.maxUses,
      },
    });
    return {
      token,
      url: `${appOrigin}/join/${token}`,
      role: invite.role,
      expiresAt: invite.expiresAt.toISOString(),
      maxUses: invite.maxUses,
    };
  }

  /** What someone sees before joining. No session needed, so it reveals little. */
  async function previewInvite(token: string) {
    const invite = await prisma.invite.findUnique({
      where: { tokenHash: tokenHashOrThrow(token) },
      include: {
        trip: { select: { title: true, destinationName: true, startDate: true, endDate: true } },
        createdBy: { select: { displayName: true } },
      },
    });
    if (!invite) throw inviteNotFound();
    if (invite.expiresAt <= new Date()) throw inviteExpired();
    if (invite.uses >= invite.maxUses) throw inviteUsedUp();

    return {
      trip: {
        title: invite.trip.title,
        destinationName: invite.trip.destinationName,
        startDate: formatDateOnly(invite.trip.startDate),
        endDate: formatDateOnly(invite.trip.endDate),
      },
      role: invite.role,
      invitedBy: invite.createdBy.displayName,
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  /**
   * Joins the trip. Claiming a use is a single conditional UPDATE: Postgres locks the
   * row, so when two people race for the last use, exactly one UPDATE matches and the
   * other gets "used up". Checking `uses < max_uses` in code first and updating second
   * would let both through.
   */
  async function acceptInvite(token: string, userId: string): Promise<AcceptResult> {
    const result = await joinTrip(token, userId);
    if (!result.alreadyMember) {
      events.publish(result.tripId, { type: 'member.joined', data: { userId } });
      // A new member brings a budget (none yet) and a pace the plans were not checked against.
      await plans.revalidateTrip(result.tripId);
    }
    return result;
  }

  async function joinTrip(token: string, userId: string): Promise<AcceptResult> {
    const tokenHash = tokenHashOrThrow(token);
    try {
      return await prisma.$transaction(async (tx) => {
        const invite = await tx.invite.findUnique({
          where: { tokenHash },
          select: { tripId: true, expiresAt: true },
        });
        if (!invite) throw inviteNotFound();

        const existing = await tx.tripMember.findUnique({
          where: { tripId_userId: { tripId: invite.tripId, userId } },
          select: { role: true },
        });
        // Already in the trip: succeed without spending a use or changing the role.
        if (existing) return { tripId: invite.tripId, role: existing.role, alreadyMember: true };

        // Parameterised raw SQL: Prisma's query API cannot compare two columns.
        const claimed = await tx.$queryRaw<{ trip_id: string; role: MemberRole }[]>`
          UPDATE "invites" SET "uses" = "uses" + 1
          WHERE "token_hash" = ${tokenHash} AND "uses" < "max_uses" AND "expires_at" > now()
          RETURNING "trip_id", "role"::text AS "role"`;
        const row = claimed[0];
        if (!row) throw invite.expiresAt <= new Date() ? inviteExpired() : inviteUsedUp();

        await tx.tripMember.create({ data: { tripId: row.trip_id, userId, role: row.role } });
        return { tripId: row.trip_id, role: row.role, alreadyMember: false };
      });
    } catch (error) {
      // The same user accepting twice at once: the second insert hits the primary key,
      // its transaction (including the use it claimed) rolls back, and they are already
      // a member.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const invite = await prisma.invite.findUniqueOrThrow({
          where: { tokenHash },
          select: { tripId: true },
        });
        const member = await prisma.tripMember.findUniqueOrThrow({
          where: { tripId_userId: { tripId: invite.tripId, userId } },
          select: { role: true },
        });
        return { tripId: invite.tripId, role: member.role, alreadyMember: true };
      }
      throw error;
    }
  }

  return { createInvite, previewInvite, acceptInvite };
}

export type InviteService = ReturnType<typeof createInviteService>;
