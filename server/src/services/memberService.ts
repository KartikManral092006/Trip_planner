import type { PrismaClient } from '../db.ts';
import type { Interest } from '../domain/interests.ts';
import { formatMoney } from '../domain/money.ts';
import type { MemberRole, Pace } from '../generated/prisma/enums.ts';
import { AppError, forbidden } from '../http/errors.ts';

export interface MemberView {
  userId: string;
  displayName: string;
  role: MemberRole;
  budgetPerPerson: string | null;
  interests: string[];
  pace: Pace;
  joinedAt: string;
}

const memberNotFound = () => new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');

export function createMemberService(deps: { prisma: PrismaClient }) {
  const { prisma } = deps;

  const toView = (member: {
    userId: string;
    role: MemberRole;
    budgetPerPerson: { toFixed(digits: number): string } | null;
    interests: string[];
    pace: Pace;
    joinedAt: Date;
    user: { displayName: string };
  }): MemberView => ({
    userId: member.userId,
    displayName: member.user.displayName,
    role: member.role,
    budgetPerPerson: formatMoney(member.budgetPerPerson),
    interests: member.interests,
    pace: member.pace,
    joinedAt: member.joinedAt.toISOString(),
  });

  /** Display names only: members never see each other's email addresses. */
  async function listMembers(tripId: string): Promise<MemberView[]> {
    const members = await prisma.tripMember.findMany({
      where: { tripId },
      include: { user: { select: { displayName: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    return members.map(toView);
  }

  /** Each member edits only their own budget, interests and pace. */
  async function updateMyMembership(
    tripId: string,
    userId: string,
    patch: { budgetPerPerson?: string | null; interests?: Interest[]; pace?: Pace },
  ): Promise<MemberView> {
    const member = await prisma.tripMember.update({
      where: { tripId_userId: { tripId, userId } },
      data: {
        ...(patch.budgetPerPerson === undefined ? {} : { budgetPerPerson: patch.budgetPerPerson }),
        // Store each interest once, in the order given.
        ...(patch.interests === undefined ? {} : { interests: [...new Set(patch.interests)] }),
        ...(patch.pace === undefined ? {} : { pace: patch.pace }),
      },
      include: { user: { select: { displayName: true } } },
    });
    return toView(member);
  }

  /**
   * The owner can remove any other member. Any other member can remove themselves
   * (leave). The owner cannot leave; they hand over or delete the trip instead.
   */
  async function removeMember(
    tripId: string,
    actor: { userId: string; role: MemberRole },
    targetUserId: string,
  ): Promise<void> {
    if (targetUserId === actor.userId) {
      if (actor.role === 'owner') {
        throw new AppError(
          409,
          'OWNER_CANNOT_LEAVE',
          'The owner cannot leave the trip. Delete the trip instead.',
        );
      }
    } else if (actor.role !== 'owner') {
      throw forbidden('Only the owner can remove other members.');
    }

    const { count } = await prisma.tripMember.deleteMany({
      where: { tripId, userId: targetUserId },
    });
    if (count === 0) throw memberNotFound();
  }

  return { listMembers, updateMyMembership, removeMember };
}

export type MemberService = ReturnType<typeof createMemberService>;
