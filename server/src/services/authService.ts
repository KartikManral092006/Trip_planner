import { findPasswordProblem } from '../auth/passwordPolicy.ts';
import { hashPassword, verifyPassword } from '../auth/passwords.ts';
import type { PrismaClient } from '../db.ts';
import { pickSuccessor } from '../domain/ownership.ts';
import { Prisma } from '../generated/prisma/client.ts';
import { AppError } from '../http/errors.ts';
import type { PlanService } from './planService.ts';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
}

const publicUserFields = { id: true, email: true, displayName: true } as const;

// One message for "no such account" and "wrong password", so the response never reveals
// whether an email is registered (OWASP Authentication Cheat Sheet).
const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');

export const normaliseEmail = (email: string) => email.trim().toLowerCase();

export function createAuthService(deps: {
  prisma: PrismaClient;
  plans: Pick<PlanService, 'revalidateTrip'>;
}) {
  const { prisma, plans } = deps;

  // Hashed once, on first use. Logging in with an unknown email still runs a full hash
  // check against it, so both failures take about the same time.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= hashPassword('timing-equaliser-not-a-password'));

  async function register(input: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<PublicUser> {
    const email = normaliseEmail(input.email);
    const problem = findPasswordProblem(input.password, {
      email,
      displayName: input.displayName,
    });
    if (problem) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The request is not valid.', [
        { path: 'password', message: problem },
      ]);
    }

    const passwordHash = await hashPassword(input.password);
    try {
      return await prisma.user.create({
        data: { email, passwordHash, displayName: input.displayName },
        select: publicUserFields,
      });
    } catch (error) {
      // Rely on the unique index rather than checking first: two simultaneous sign-ups
      // with the same email cannot both succeed. Registration has to reveal that the
      // email is taken; without email verification (a v1 non-goal) there is no way not to.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
      }
      throw error;
    }
  }

  async function login(input: { email: string; password: string }): Promise<PublicUser> {
    const user = await prisma.user.findUnique({ where: { email: normaliseEmail(input.email) } });
    if (!user) {
      await verifyPassword(input.password, await getDummyHash());
      throw invalidCredentials();
    }
    if (!(await verifyPassword(input.password, user.passwordHash))) throw invalidCredentials();
    return { id: user.id, email: user.email, displayName: user.displayName };
  }

  /**
   * Deletes the account for real (PLAN.md section 15). Trips the user owns are handed to
   * another member, or deleted if no one else is in them. All in one transaction, so a
   * failure halfway leaves nothing changed.
   */
  /** Deletes the account; returns the trips deleted with it (those with no other member). */
  async function deleteAccount(userId: string, password: string): Promise<string[]> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    // Re-authentication for a destructive action.
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      throw invalidCredentials();
    }

    const { deletedTripIds, memberOf } = await prisma.$transaction(async (tx) => {
      const deletedTripIds: string[] = [];
      const memberOf = await tx.tripMember.findMany({
        where: { userId },
        select: { tripId: true },
      });
      const ownedTrips = await tx.trip.findMany({
        where: { ownerId: userId },
        select: {
          id: true,
          members: {
            where: { userId: { not: userId } },
            select: { userId: true, role: true, joinedAt: true },
          },
        },
      });

      for (const trip of ownedTrips) {
        const successor = pickSuccessor(trip.members);
        if (!successor) {
          await tx.trip.delete({ where: { id: trip.id } });
          deletedTripIds.push(trip.id);
          continue;
        }
        await tx.tripMember.update({
          where: { tripId_userId: { tripId: trip.id, userId: successor.userId } },
          data: { role: 'owner' },
        });
        await tx.trip.update({ where: { id: trip.id }, data: { ownerId: successor.userId } });
      }

      // Cascades remove the user's memberships and the invites they created.
      await tx.user.delete({ where: { id: userId } });
      return { deletedTripIds, memberOf };
    });

    // Every trip they were in and that still exists has one member fewer: check its plans.
    const deleted = new Set(deletedTripIds);
    for (const { tripId } of memberOf) {
      if (!deleted.has(tripId)) await plans.revalidateTrip(tripId);
    }
    return deletedTripIds;
  }

  return { register, login, deleteAccount };
}

export type AuthService = ReturnType<typeof createAuthService>;
