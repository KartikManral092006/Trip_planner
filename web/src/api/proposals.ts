import { apiFetch } from './client.ts';
import type { PlanStatus } from './plans.ts';

/*
 * Votes (server/src/routes/proposals.ts, D77). The assistant asks the group a question
 * with 2 to 4 options; every member votes once and may change the vote until the owner
 * closes it. Answers give each option's count and the reader's own vote, never who chose
 * what. Questions, labels and details are the model's words: untrusted text, shown as text.
 */

/** How a closed vote ended (ProposalOutcome in server/src/services/proposalService.ts). */
export type ProposalOutcome =
  | { kind: 'winner'; optionId: string }
  | { kind: 'tie'; optionIds: string[] }
  | { kind: 'no_votes' };

export interface ProposalOption {
  id: string;
  position: number;
  label: string;
  details: string | null;
  /** The plan version this option stands for, if it is one. */
  plan: { id: string; versionNo: number; status: PlanStatus } | null;
  votes: number;
}

/** ProposalView in server/src/services/proposalService.ts. */
export interface Proposal {
  id: string;
  tripId: string;
  question: string;
  status: 'open' | 'closed';
  createdAt: string;
  closedAt: string | null;
  createdByRunId: string | null;
  /** Members who can vote now. */
  memberCount: number;
  votesCast: number;
  /** The option the reader voted for, if any. */
  myVote: string | null;
  options: ProposalOption[];
  /** Null while the vote is open. */
  outcome: ProposalOutcome | null;
}

export const proposalsKey = (tripId: string) => ['trips', tripId, 'proposals'] as const;

const proposalPath = (proposalId: string) => `/proposals/${encodeURIComponent(proposalId)}`;

/** Newest first. */
export async function listProposals(tripId: string): Promise<Proposal[]> {
  const path = `/trips/${encodeURIComponent(tripId)}/proposals`;
  return (await apiFetch<{ proposals: Proposal[] }>(path)).proposals;
}

/** Any member. Voting again replaces the vote; a closed vote answers 409 PROPOSAL_CLOSED. */
export async function vote(proposalId: string, optionId: string): Promise<Proposal> {
  const path = `${proposalPath(proposalId)}/vote`;
  return (await apiFetch<{ proposal: Proposal }>(path, { method: 'POST', body: { optionId } }))
    .proposal;
}

/** Owner only. */
export async function closeProposal(proposalId: string): Promise<Proposal> {
  const path = `${proposalPath(proposalId)}/close`;
  return (await apiFetch<{ proposal: Proposal }>(path, { method: 'POST' })).proposal;
}
