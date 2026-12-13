import type { MemberRole } from '../generated/prisma/enums.ts';

/*
 * Who takes over a trip when its owner deletes their account (decided at the start of
 * Phase 1): the longest-standing editor, otherwise the longest-standing viewer. If no
 * one else is in the trip, there is no successor and the trip is deleted.
 */

export interface MemberCandidate {
  userId: string;
  role: MemberRole;
  joinedAt: Date;
}

const ROLE_PRIORITY: Record<MemberRole, number> = { owner: 0, editor: 1, viewer: 2 };

export function pickSuccessor(
  otherMembers: readonly MemberCandidate[],
): MemberCandidate | undefined {
  return [...otherMembers].sort(
    (a, b) =>
      ROLE_PRIORITY[a.role] - ROLE_PRIORITY[b.role] ||
      a.joinedAt.getTime() - b.joinedAt.getTime() ||
      // Final tie-break so the result never depends on database row order.
      a.userId.localeCompare(b.userId),
  )[0];
}
