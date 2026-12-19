import type { PrismaClient } from '../db.ts';
import type { Interest } from '../domain/interests.ts';
import { formatMoney } from '../domain/money.ts';
import type { MemberRole, Pace } from '../generated/prisma/enums.ts';
import { AppError, forbidden } from '../http/errors.ts';
import type { PlanService } from './planService.ts';

export interface MemberView {
  userId: string;
  displayName: string;
  role: MemberRole;
  /** Whether the member has entered a budget. Everyone sees this. */
  hasBudget: boolean;
  /**
   * The amount, on the viewer's own row only; null on every other row, entered or not
   * (D92). Friends may not want to share it, and the plan needs only the lowest.
   */
  budgetPerPerson: string | null;
  interests: string[];
  pace: Pace;
  joinedAt: string;
}

const memberNotFound = () => new AppError(404, 'MEMBER_NOT_FOUND', 'Member not found.');

export function createMemberService(deps: {
  prisma: PrismaClient;
  plans: Pick<PlanService, 'revalidateTrip'>;
}) {
  const { prisma, plans } = deps;

  /** `viewerId` is the user who will see the view: only their own amount is included. */
  const toView = (
    member: {
      userId: string;
      role: MemberRole;
      budgetPerPerson: { toFixed(digits: number): string } | null;
      interests: string[];
      pace: Pace;
      joinedAt: Date;
      user: { displayName: string };
    },
    viewerId: string,
  ): MemberView => ({
    userId: member.userId,
    displayName: member.user.displayName,
    role: member.role,
    hasBudget: member.budgetPerPerson !== null,
    budgetPerPerson: member.userId === viewerId ? formatMoney(member.budgetPerPerson) : null,
    interests: member.interests,
    pace: member.pace,
    joinedAt: member.joinedAt.toISOString(),
  });

  /**
   * The trip's members as `viewerId` may see them: display names, never email addresses,
   * and no budget amount but the viewer's own.
   */
  async function listMembers(tripId: string, viewerId: string): Promise<MemberView[]> {
    const members = await prisma.tripMember.findMany({
      where: { tripId },
      include: { user: { select: { displayName: true } } },
      orderBy: { joinedAt: 'asc' },
    });
    return members.map((member) => toView(member, viewerId));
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
    // The validator reads budgets and paces; interests only guide the agent.
    if (patch.budgetPerPerson !== undefined || patch.pace !== undefined) {
      await plans.revalidateTrip(tripId);
    }
    return toView(member, userId);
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
    // The group's lowest budget and most relaxed pace may have changed.
    await plans.revalidateTrip(tripId);
  }

  return { listMembers, updateMyMembership, removeMember };
}

export type MemberService = ReturnType<typeof createMemberService>;
