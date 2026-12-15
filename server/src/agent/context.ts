import type { PrismaClient } from '../db.ts';
import { formatDateOnly, parseDateOnly, tripLengthDays } from '../domain/dates.ts';
import { formatMoney } from '../domain/money.ts';
import { computeTotals, fromMinorUnits, toMinorUnits } from '../planning/budget.ts';
import { VALIDATION_SETTINGS } from '../planning/settings.ts';
import { dateOfDay, groupPace } from '../planning/validator.ts';
import type { PlanService, PlanView } from '../services/planService.ts';
import type { ProposalService, ProposalView } from '../services/proposalService.ts';
import type { PlaceRefs } from './placeRefs.ts';
import { cleanLine } from './prompt.ts';

/*
 * The trip as the agent sees it: the first message of every run and the get_trip_context
 * tool (PLAN.md section 9). Built from the database each time, so a run always works from
 * current budgets and the latest plan.
 *
 * Members are anonymous ("Member A" ...), and every amount the agent might need is worked
 * out here: the agent never does arithmetic (PLAN.md goal 1).
 */

/** "Member A" for the first member to join, and so on. */
export function memberLabel(index: number): string {
  return index < 26 ? `Member ${String.fromCharCode(65 + index)}` : `Member ${index + 1}`;
}

/**
 * A plan reduced to what the agent needs to revise it. Place names are map data (untrusted).
 * Places appear by the run's short references, so the model can reuse them (D61).
 */
function planForAgent(plan: PlanView, placeRefs: PlaceRefs) {
  return {
    planId: plan.id,
    versionNo: plan.versionNo,
    status: plan.status,
    days: plan.days.map((day) => ({
      dayNo: day.dayNo,
      date: day.date,
      items: day.items.map((item) => ({
        placeId: placeRefs.refFor(item.place),
        name: cleanLine(item.place.name, 80),
        start: item.start,
        end: item.end,
        outdoor: item.outdoor,
        travelFromPrevious: item.travelFromPrevious?.profile ?? null,
        costPerPerson: item.costPerPerson,
      })),
    })),
    errors: plan.validation.errors.map(({ rule, message }) => ({ rule, message })),
    warnings: plan.validation.warnings.map(({ rule, message }) => ({ rule, message })),
    totals: plan.validation.totals,
  };
}

/** How many of the newest votes the agent sees: enough to follow up, few enough to stay short. */
export const PROPOSALS_IN_CONTEXT = 3;

/**
 * A vote as the agent sees it: the counts and, once closed, the result in words. Never who
 * voted for what (D77). The question and labels were the agent's own, but are cleaned like
 * any stored text.
 */
function proposalForAgent(proposal: ProposalView) {
  const label = (optionId: string) =>
    cleanLine(proposal.options.find((option) => option.id === optionId)?.label ?? '', 120);
  const { outcome } = proposal;
  return {
    question: cleanLine(proposal.question, 300),
    options: proposal.options.map((option) => ({
      label: cleanLine(option.label, 120),
      planVersion: option.plan?.versionNo ?? null,
      votes: option.votes,
    })),
    votesCast: proposal.votesCast,
    members: proposal.memberCount,
    result:
      outcome === null
        ? 'Still open: these are the votes so far.'
        : outcome.kind === 'winner'
          ? `Closed. The group chose: ${label(outcome.optionId)}.`
          : outcome.kind === 'tie'
            ? `Closed as a tie between: ${outcome.optionIds.map(label).join('; ')}.`
            : 'Closed with no votes.',
  };
}

export async function buildTripContext(
  prisma: PrismaClient,
  planService: Pick<PlanService, 'getPlan'>,
  proposalService: Pick<ProposalService, 'recentProposals'>,
  tripId: string,
  today: Date,
  placeRefs: PlaceRefs,
) {
  const trip = await prisma.trip.findUniqueOrThrow({
    where: { id: tripId },
    include: {
      members: { orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }] },
      categoryBudgets: true,
    },
  });
  const startDate = formatDateOnly(trip.startDate);
  const endDate = formatDateOnly(trip.endDate);
  const tripDays = tripLengthDays(parseDateOnly(startDate), parseDateOnly(endDate));

  const labels = new Map(trip.members.map((member, index) => [member.userId, memberLabel(index)]));
  const memberBudgets = trip.members.map((member) => formatMoney(member.budgetPerPerson));
  const categoryBudgets = Object.fromEntries(
    trip.categoryBudgets.map((row) => [row.category, row.amountPerPersonPerDay.toFixed(2)]),
  );
  // Totals for a plan with no item costs: what the category budgets alone come to.
  const base = computeTotals({
    currency: trip.currency,
    tripDays,
    categoryBudgets,
    itemCosts: [],
    memberBudgets,
  });
  const lowest = base.lowestMemberBudget;
  const leftMinor =
    lowest === null ? null : toMinorUnits(lowest) - toMinorUnits(base.categoriesPerPerson);
  const pace = groupPace(trip.members);

  // The accepted plan if there is one, else the newest version.
  const current =
    (await prisma.plan.findFirst({
      where: { tripId, status: 'accepted' },
      select: { id: true },
    })) ??
    (await prisma.plan.findFirst({
      where: { tripId },
      orderBy: { versionNo: 'desc' },
      select: { id: true },
    }));

  const context = {
    today: formatDateOnly(today),
    trip: {
      destination: cleanLine(trip.destinationName, 120),
      startDate,
      endDate,
      days: Array.from({ length: tripDays }, (_, index) => ({
        dayNo: index + 1,
        date: dateOfDay(startDate, index + 1),
      })),
      currency: trip.currency,
    },
    members: trip.members.map((member, index) => ({
      label: memberLabel(index),
      budgetPerPerson: formatMoney(member.budgetPerPerson),
      pace: member.pace,
      interests: member.interests,
    })),
    rules: {
      // Spelled out: the first real runs spent reasoning on what a bare pace name meant (D55).
      dailyLimitHours: pace?.limitH ?? null,
      dailyLimitReason: pace
        ? `Activities plus travel per day, for everyone: the most relaxed pace in the group (${pace.pace}) sets it.`
        : null,
      maxDistanceKm: VALIDATION_SETTINGS.maxDistanceKm,
      travelBufferMin: VALIDATION_SETTINGS.travelBufferMin,
      rainWarningAtPct: VALIDATION_SETTINGS.rainProbabilityPct,
    },
    budget: {
      categoryBudgetsPerPersonPerDay: categoryBudgets,
      categoriesTotalPerPerson: base.categoriesPerPerson,
      lowestMemberBudget: lowest,
      // Negative when the category budgets alone exceed the lowest budget.
      leftForItemCostsPerPerson:
        leftMinor === null
          ? null
          : leftMinor >= 0
            ? fromMinorUnits(leftMinor)
            : `-${fromMinorUnits(-leftMinor)}`,
      note: 'Members enter item costs themselves; you cannot.',
    },
    currentPlan: current ? planForAgent(await planService.getPlan(current.id), placeRefs) : null,
    // Newest first.
    votes: (await proposalService.recentProposals(tripId, PROPOSALS_IN_CONTEXT)).map(
      proposalForAgent,
    ),
  };
  return { context, labels };
}

export type TripContext = Awaited<ReturnType<typeof buildTripContext>>['context'];
