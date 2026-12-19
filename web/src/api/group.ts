import { apiFetch } from './client.ts';
import type { MemberRole } from './trips.ts';

/*
 * The Group tab's calls (server/src/routes/members.ts, budgets.ts, invites.ts) and the
 * public invite pages. Amounts cross the API as decimal strings ("1500.50"), never as
 * numbers, so no amount passes through a binary float (server/src/domain/money.ts).
 */

/** The fixed list in server/src/domain/interests.ts. */
export const INTERESTS = [
  'history',
  'museums_art',
  'food',
  'nature',
  'spiritual',
  'shopping',
  'nightlife',
  'adventure',
  'relaxation',
  'architecture',
] as const;
export type Interest = (typeof INTERESTS)[number];

export const PACES = ['relaxed', 'normal', 'packed'] as const;
export type Pace = (typeof PACES)[number];

/** A member as the API returns it (MemberView): display name only, never the email. */
export interface Member {
  userId: string;
  displayName: string;
  role: MemberRole;
  /** Whether the member has entered a budget. */
  hasBudget: boolean;
  /**
   * Your own total for the whole trip, or null when not entered. Always null on other
   * members' rows: the API sends nobody else's amount (D92).
   */
  budgetPerPerson: string | null;
  interests: Interest[];
  pace: Pace;
  joinedAt: string;
}

export interface MyPreferences {
  budgetPerPerson: string | null;
  interests: Interest[];
  pace: Pace;
}

export const BUDGET_CATEGORIES = ['stay', 'food', 'local_transport', 'other'] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];
/** Per person per day; null when the group has not set it. */
export type CategoryBudgets = Record<BudgetCategory, string | null>;

export type InviteRole = 'editor' | 'viewer';

/** A new invite. The token is in this answer only: the server keeps just its hash. */
export interface CreatedInvite {
  token: string;
  url: string;
  role: InviteRole;
  expiresAt: string;
  maxUses: number;
}

/** What anyone with the link sees before joining (no session needed). */
export interface InvitePreview {
  trip: { title: string; destinationName: string; startDate: string; endDate: string };
  role: InviteRole;
  invitedBy: string;
  expiresAt: string;
}

const tripPath = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`;
const invitePath = (token: string) => `/invites/${encodeURIComponent(token)}`;

export const membersKey = (tripId: string) => ['trips', tripId, 'members'] as const;
export const budgetsKey = (tripId: string) => ['trips', tripId, 'category-budgets'] as const;
export const inviteKey = (token: string) => ['invites', token] as const;

export async function listMembers(tripId: string): Promise<Member[]> {
  return (await apiFetch<{ members: Member[] }>(`${tripPath(tripId)}/members`)).members;
}

export async function updateMyPreferences(
  tripId: string,
  preferences: MyPreferences,
): Promise<Member> {
  const path = `${tripPath(tripId)}/members/me`;
  return (await apiFetch<{ member: Member }>(path, { method: 'PATCH', body: preferences })).member;
}

export async function getCategoryBudgets(tripId: string): Promise<CategoryBudgets> {
  const path = `${tripPath(tripId)}/category-budgets`;
  return (await apiFetch<{ budgets: CategoryBudgets }>(path)).budgets;
}

/** Replaces the whole set: a category sent as null is cleared. Owner only. */
export async function replaceCategoryBudgets(
  tripId: string,
  budgets: CategoryBudgets,
): Promise<CategoryBudgets> {
  const path = `${tripPath(tripId)}/category-budgets`;
  return (await apiFetch<{ budgets: CategoryBudgets }>(path, { method: 'PUT', body: budgets }))
    .budgets;
}

/** Owner only. Expiry (7 days) and uses (10) are the API's defaults. */
export async function createInvite(tripId: string, role: InviteRole): Promise<CreatedInvite> {
  const path = `${tripPath(tripId)}/invites`;
  return (await apiFetch<{ invite: CreatedInvite }>(path, { method: 'POST', body: { role } }))
    .invite;
}

export async function previewInvite(token: string): Promise<InvitePreview> {
  return (await apiFetch<{ invite: InvitePreview }>(invitePath(token))).invite;
}

export async function acceptInvite(
  token: string,
): Promise<{ tripId: string; role: MemberRole; alreadyMember: boolean }> {
  return apiFetch(`${invitePath(token)}/accept`, { method: 'POST' });
}
