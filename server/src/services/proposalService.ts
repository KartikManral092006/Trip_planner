import { z } from 'zod';
import type { PrismaClient } from '../db.ts';
import type { EventBus } from '../events/bus.ts';
import { Prisma } from '../generated/prisma/client.ts';
import type { PlanStatus } from '../generated/prisma/enums.ts';
import { AppError, proposalNotFound } from '../http/errors.ts';
import { storedReportSchema } from '../planning/report.ts';

/*
 * Proposals and votes (PLAN.md sections 7 and 11). The agent asks the group to choose
 * between 2 to 4 options (propose_options); every member votes, once, and may change the
 * vote until the owner closes the proposal (D76). The result is counted from the votes when
 * it is read, never stored, so it always matches the votes shown.
 */

export interface NewProposal {
  question: string;
  options: readonly {
    label: string;
    details?: string | undefined;
    /** A saved plan version of the trip, when the option is a plan. */
    planVersion?: number | undefined;
  }[];
}

/** How a closed proposal ended. A tie has no winner; nothing is decided for the group. */
export type ProposalOutcome =
  | { kind: 'winner'; optionId: string }
  | { kind: 'tie'; optionIds: string[] }
  | { kind: 'no_votes' };

export interface ProposalOptionView {
  id: string;
  position: number;
  label: string;
  details: string | null;
  plan: { id: string; versionNo: number; status: PlanStatus } | null;
  votes: number;
}

export interface ProposalView {
  id: string;
  tripId: string;
  question: string;
  status: 'open' | 'closed';
  createdAt: string;
  closedAt: string | null;
  createdByRunId: string | null;
  /** Members who could vote now; votes from people who left are already gone. */
  memberCount: number;
  votesCast: number;
  /** The option the reader chose, if any. */
  myVote: string | null;
  options: ProposalOptionView[];
  /** Only once closed: until then the counts are the state of an open vote. */
  outcome: ProposalOutcome | null;
}

export const MAX_OPTIONS = 4;
export const MIN_OPTIONS = 2;

/** The option with the most votes; several with the same top count are a tie. */
export function outcomeOf(options: readonly { id: string; votes: number }[]): ProposalOutcome {
  const top = Math.max(0, ...options.map((option) => option.votes));
  if (top === 0) return { kind: 'no_votes' };
  const leaders = options.filter((option) => option.votes === top).map((option) => option.id);
  return leaders.length === 1
    ? { kind: 'winner', optionId: leaders[0] ?? '' }
    : { kind: 'tie', optionIds: leaders };
}

const detailsSchema = z.object({ text: z.string() });

const proposalClosed = () =>
  new AppError(409, 'PROPOSAL_CLOSED', 'This vote is closed: it can no longer be changed.');

const refused = (code: string, message: string, details?: unknown) =>
  new AppError(422, code, message, details);

const VIEW_INCLUDE = {
  options: {
    orderBy: { position: 'asc' },
    include: {
      plan: { select: { id: true, versionNo: true, status: true } },
      _count: { select: { votes: true } },
    },
  },
} satisfies Prisma.ProposalInclude;

type ProposalRow = Prisma.ProposalGetPayload<{ include: typeof VIEW_INCLUDE }>;

function toView(row: ProposalRow, memberCount: number, myVote: string | null): ProposalView {
  const options = row.options.map((option) => {
    const details = detailsSchema.safeParse(option.details);
    return {
      id: option.id,
      position: option.position,
      label: option.label,
      details: details.success ? details.data.text : null,
      plan: option.plan,
      votes: option._count.votes,
    };
  });
  return {
    id: row.id,
    tripId: row.tripId,
    question: row.question,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    createdByRunId: row.createdByRunId,
    memberCount,
    votesCast: options.reduce((sum, option) => sum + option.votes, 0),
    myVote,
    options,
    outcome: row.status === 'closed' ? outcomeOf(options) : null,
  };
}

export function createProposalService(deps: {
  prisma: PrismaClient;
  events: Pick<EventBus, 'publish'>;
  now?: () => Date;
}) {
  const { prisma, events } = deps;
  const now = deps.now ?? (() => new Date());

  async function views(
    where: Prisma.ProposalWhereInput,
    tripId: string,
    userId: string | null,
    take?: number,
  ): Promise<ProposalView[]> {
    const [rows, memberCount, mine] = await Promise.all([
      prisma.proposal.findMany({
        where,
        include: VIEW_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(take === undefined ? {} : { take }),
      }),
      prisma.tripMember.count({ where: { tripId } }),
      userId === null
        ? Promise.resolve([])
        : prisma.vote.findMany({
            where: { tripId, userId, proposal: where },
            select: { proposalId: true, optionId: true },
          }),
    ]);
    const myVotes = new Map(mine.map((vote) => [vote.proposalId, vote.optionId]));
    return rows.map((row) => toView(row, memberCount, myVotes.get(row.id) ?? null));
  }

  /** Every proposal of the trip, newest first, with the reader's own vote. */
  function listProposals(tripId: string, userId: string): Promise<ProposalView[]> {
    return views({ tripId }, tripId, userId);
  }

  /** The newest proposals, with counts but no reader: what the agent sees. */
  function recentProposals(tripId: string, take: number): Promise<ProposalView[]> {
    return views({ tripId }, tripId, null, take);
  }

  async function getProposal(proposalId: string, userId: string): Promise<ProposalView> {
    const row = await prisma.proposal.findUnique({
      where: { id: proposalId },
      select: { tripId: true },
    });
    if (!row) throw proposalNotFound();
    const [view] = await views({ id: proposalId }, row.tripId, userId);
    if (!view) throw proposalNotFound();
    return view;
  }

  /**
   * Creates a proposal from the agent's propose_options call. An option may name a plan
   * version; it must be one of this trip's, not replaced, and without errors (PLAN.md
   * section 8: a plan with errors cannot be proposed). A named draft becomes `proposed`.
   */
  async function createProposal(
    tripId: string,
    proposal: NewProposal,
    meta: { createdByRunId: string | null },
  ): Promise<ProposalView> {
    const count = proposal.options.length;
    if (count < MIN_OPTIONS || count > MAX_OPTIONS) {
      throw refused('PROPOSAL_INVALID', `A vote needs ${MIN_OPTIONS} to ${MAX_OPTIONS} options.`);
    }
    const labels = proposal.options.map((option) => option.label.trim().toLowerCase());
    if (new Set(labels).size !== labels.length) {
      throw refused('PROPOSAL_INVALID', 'Each option needs a different label.');
    }

    const created = await prisma.$transaction(async (tx) => {
      // Serialises with accepting a plan, which changes plan statuses too.
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId}::uuid FOR UPDATE`;
      const versions = [...new Set(proposal.options.flatMap((option) => option.planVersion ?? []))];
      const plans = await tx.plan.findMany({
        where: { tripId, versionNo: { in: versions } },
        select: { id: true, versionNo: true, status: true, validation: true },
      });
      const byVersion = new Map(plans.map((plan) => [plan.versionNo, plan]));
      for (const version of versions) {
        const plan = byVersion.get(version);
        if (!plan) {
          throw refused('PLAN_VERSION_NOT_FOUND', `This trip has no plan version ${version}.`, {
            planVersion: version,
          });
        }
        if (plan.status === 'superseded') {
          throw refused(
            'PLAN_NOT_PROPOSABLE',
            `Plan version ${version} has been replaced and cannot be proposed.`,
            { planVersion: version },
          );
        }
        const errors = storedReportSchema.parse(plan.validation).errors.length;
        if (errors > 0) {
          throw refused(
            'PLAN_HAS_ERRORS',
            `Plan version ${version} has ${errors} error${errors === 1 ? '' : 's'}; only a plan without errors can be proposed.`,
            { planVersion: version },
          );
        }
      }
      await tx.plan.updateMany({
        where: { id: { in: plans.map((plan) => plan.id) }, status: 'draft' },
        data: { status: 'proposed' },
      });
      return tx.proposal.create({
        data: {
          tripId,
          question: proposal.question,
          createdByRunId: meta.createdByRunId,
          options: {
            create: proposal.options.map((option, index) => ({
              position: index + 1,
              label: option.label,
              ...(option.details === undefined ? {} : { details: { text: option.details } }),
              planId:
                option.planVersion === undefined
                  ? null
                  : (byVersion.get(option.planVersion)?.id ?? null),
            })),
          },
        },
        select: { id: true },
      });
    });

    events.publish(tripId, { type: 'proposal.created', data: { proposalId: created.id } });
    const [view] = await views({ id: created.id }, tripId, null);
    if (!view) throw new Error('unreachable: the proposal was just created');
    return view;
  }

  /**
   * A member's vote: one per member, replaced by a new one until the proposal closes
   * (PLAN.md section 14). The proposal's row is locked, so a vote and the owner's close
   * cannot interleave: a vote either counts before the close or is refused after it.
   */
  async function vote(proposalId: string, userId: string, optionId: string): Promise<ProposalView> {
    const tripId = await prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: string; trip_id: string }[]>`
        SELECT status::text AS status, trip_id::text AS trip_id
        FROM proposals WHERE id = ${proposalId}::uuid FOR UPDATE`;
      if (!row) throw proposalNotFound();
      if (row.status !== 'open') throw proposalClosed();
      const option = await tx.proposalOption.findFirst({
        where: { id: optionId, proposalId },
        select: { id: true },
      });
      if (!option) {
        throw refused('OPTION_NOT_FOUND', 'That option is not part of this vote.');
      }
      try {
        await tx.vote.upsert({
          where: { proposalId_userId: { proposalId, userId } },
          create: { proposalId, tripId: row.trip_id, userId, optionId },
          update: { optionId },
        });
      } catch (error) {
        // The voter stopped being a member after the route checked: the database refuses
        // the vote (votes_trip_id_user_id_fkey), and they get the non-member answer.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
          throw proposalNotFound();
        }
        throw error;
      }
      return row.trip_id;
    });
    events.publish(tripId, { type: 'vote.cast', data: { proposalId } });
    return getProposal(proposalId, userId);
  }

  /** The owner ends the vote (D76). Closing twice is refused, so a result never moves. */
  async function closeProposal(proposalId: string, userId: string): Promise<ProposalView> {
    const { count } = await prisma.proposal.updateMany({
      where: { id: proposalId, status: 'open' },
      data: { status: 'closed', closedAt: now() },
    });
    // The route checked that the proposal exists, so nothing updated means it was closed.
    if (count === 0) throw proposalClosed();
    const view = await getProposal(proposalId, userId);
    events.publish(view.tripId, { type: 'proposal.closed', data: { proposalId } });
    return view;
  }

  return { listProposals, recentProposals, getProposal, createProposal, vote, closeProposal };
}

export type ProposalService = ReturnType<typeof createProposalService>;
