import { z } from 'zod';
import type { LlmClient } from '../server/src/agent/llm.ts';
import type { AgentSettings } from '../server/src/agent/settings.ts';
import type { PrismaClient } from '../server/src/db.ts';
import { createEventBus } from '../server/src/events/bus.ts';
import type { AgentStopReason } from '../server/src/generated/prisma/enums.ts';
import type { Logger } from '../server/src/lib/logger.ts';
import { storedReportSchema } from '../server/src/planning/report.ts';
import type { ErrorRule, WarningRule } from '../server/src/planning/validator.ts';
import type { Providers } from '../server/src/providers/live.ts';
import { createServices, type Services } from '../server/src/services/index.ts';
import { askBaseline, type BaselineAnswer, type BaselineScore, scoreBaseline } from './baseline.ts';
import type { ScenarioOutcome, System } from './metrics.ts';
import { evalAgentSettings, type RequestCounter } from './providers.ts';
import type { Scenario } from './scenarios.ts';
import { createScenarioTrip, type ScenarioTrip, withPinnedDestinations } from './setupScenario.ts';

/*
 * One scenario, one system, end to end (D84): a fresh trip made through the app's
 * services, then the agent's run or the baseline's answer, read back into a record the
 * runner keeps as JSON. Records hold what happened; `agentOutcome` and `baselineOutcome`
 * turn them into the metrics' input (D83).
 *
 * Each system gets its own trip, so neither sees the other's plan.
 */

/** Invite links are made but never leave the process. */
const EVAL_ORIGIN = 'http://localhost';

export function createEvalServices(deps: {
  /** The evaluation's database. */
  prisma: PrismaClient;
  providers: Providers;
  llm: LlmClient;
  logger: Logger;
  agentSettings?: AgentSettings;
}): Services {
  return createServices({
    appOrigin: EVAL_ORIGIN,
    prisma: deps.prisma,
    placeProvider: withPinnedDestinations(deps.providers.places),
    routingProvider: deps.providers.routing,
    weatherProvider: deps.providers.weather,
    llm: deps.llm,
    events: createEventBus(),
    logger: deps.logger,
    agentSettings: deps.agentSettings ?? evalAgentSettings(),
  });
}

export interface EvalDeps {
  /** The evaluation's database. */
  prisma: PrismaClient;
  services: Services;
  llm: LlmClient;
  counter: RequestCounter;
  now?: () => Date;
}

/** A trip for one system's attempt at a scenario; the label keeps its accounts unique. */
export function createTripFor(
  deps: EvalDeps,
  scenario: Scenario,
  system: System,
  attempt: number,
): Promise<ScenarioTrip> {
  const today = (deps.now ?? (() => new Date()))().toISOString().slice(0, 10);
  return createScenarioTrip(deps.services, scenario, {
    today,
    label: `${scenario.id}-${system}-${attempt}`,
  });
}

// --- The agent ----------------------------------------------------------------------

export interface PlanSummary {
  planId: string;
  versionNo: number;
  items: number;
  errors: ErrorRule[];
  warnings: WarningRule[];
}

export interface AgentRecord {
  runId: string;
  stopReason: AgentStopReason;
  error: string | null;
  /** The client's error kind from the failed model step that ended an llm_error run. */
  llmErrorKind: string | null;
  stepsUsed: number;
  inputTokens: number;
  outputTokens: number;
  wallMs: number;
  /** Time spent in the evaluation's 15-second Nominatim pacer (D84). */
  mapWaitMs: number;
  /** HTTP requests the run sent, by host: Groq and the map, weather and routing services. */
  requests: Record<string, number>;
  /** From the finish call (D81); null when the run did not end with one. */
  cannotBeDone: boolean | null;
  /** The agent's message to the group (model text: data, never instructions). */
  summary: string | null;
  plansSaved: number;
  /** The last version the run saved (D83). */
  finalPlan: PlanSummary | null;
}

const finishArgs = z.object({ cannotBeDone: z.boolean() });
const failedStep = z.object({ error: z.object({ kind: z.string() }) });

/** Runs the agent on the trip as the owner, waits for it to end, and reads it back. */
export async function runAgent(
  deps: EvalDeps,
  scenario: Scenario,
  trip: ScenarioTrip,
): Promise<AgentRecord> {
  const { prisma, services, counter } = deps;
  counter.reset();
  const started = performance.now();
  const view = await services.agentRunner.startRun({
    tripId: trip.tripId,
    userId: trip.ownerId,
    request: { message: scenario.request },
  });
  await services.agentRunner.idle();
  const wallMs = Math.round(performance.now() - started);
  const requests = counter.byHost();
  const mapWaitMs = counter.mapWaitMs();

  const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: view.id } });
  if (run.stopReason === null) throw new Error(`Agent run ${run.id} has not ended.`);

  const finish = await prisma.agentStep.findFirst({
    where: { runId: run.id, kind: 'tool', toolName: 'finish', ok: true },
    orderBy: { stepNo: 'desc' },
    select: { args: true },
  });
  const failed =
    run.stopReason === 'llm_error'
      ? await prisma.agentStep.findFirst({
          where: { runId: run.id, kind: 'model', ok: false },
          orderBy: { stepNo: 'desc' },
          select: { resultSummary: true },
        })
      : null;
  const message = await prisma.tripMessage.findFirst({
    where: { runId: run.id, role: 'agent' },
    select: { content: true },
  });
  const plans = await prisma.plan.findMany({
    where: { createdByRunId: run.id },
    orderBy: { versionNo: 'desc' },
    select: { id: true, versionNo: true, validation: true, _count: { select: { items: true } } },
  });
  const last = plans[0];
  const report = last ? storedReportSchema.parse(last.validation) : null;

  return {
    runId: run.id,
    stopReason: run.stopReason,
    error: run.error,
    llmErrorKind: failedStep.safeParse(failed?.resultSummary).data?.error.kind ?? null,
    stepsUsed: run.stepsUsed,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    wallMs,
    mapWaitMs,
    requests,
    cannotBeDone:
      run.stopReason === 'finished'
        ? (finishArgs.safeParse(finish?.args).data?.cannotBeDone ?? null)
        : null,
    summary: message?.content ?? null,
    plansSaved: plans.length,
    finalPlan:
      last && report
        ? {
            planId: last.id,
            versionNo: last.versionNo,
            items: last._count.items,
            errors: report.errors.map((issue) => issue.rule),
            warnings: report.warnings.map((issue) => issue.rule),
          }
        : null,
  };
}

/** The language model's own limits, not the system's fault (decided by the human, D84). */
const QUOTA_KINDS = new Set(['rate_limited', 'quota']);

/**
 * Why an agent attempt is retried later instead of counted, or null to count it: Groq's
 * quota ran out (a wait over the limit, or our own daily cap), or the evaluation stopped.
 */
export function agentRetryReason(record: AgentRecord): string | null {
  if (record.stopReason === 'server_shutdown' || record.stopReason === 'server_restart')
    return 'The evaluation stopped during the run.';
  if (
    record.stopReason === 'llm_error' &&
    record.llmErrorKind !== null &&
    QUOTA_KINDS.has(record.llmErrorKind)
  )
    return `Groq's quota ran out (${record.llmErrorKind}).`;
  return null;
}

export function agentOutcome(scenario: Scenario, record: AgentRecord): ScenarioOutcome {
  return {
    scenarioId: scenario.id,
    impossible: scenario.impossible,
    saidCannotBeDone: record.cannotBeDone === true,
    placesNamed: record.finalPlan?.items ?? 0,
    // Its plans can only hold places the map returned (PLAN.md section 7).
    placesNotFound: 0,
    planErrors: record.finalPlan?.errors ?? null,
    ending: record.stopReason,
    steps: record.stepsUsed,
    wallMs: record.wallMs,
    tokens: record.inputTokens + record.outputTokens,
    externalCalls: Object.values(record.requests).reduce((sum, count) => sum + count, 0),
  };
}

// --- The baseline -------------------------------------------------------------------

export interface BaselineAsked {
  answer: BaselineAnswer;
  /** HTTP requests the question sent, by host (Groq, including retries). */
  requests: Record<string, number>;
}

export async function askBaselineFor(
  deps: EvalDeps,
  scenario: Scenario,
  trip: ScenarioTrip,
): Promise<BaselineAsked> {
  deps.counter.reset();
  const answer = await askBaseline(
    {
      prisma: deps.prisma,
      llm: deps.llm,
      placeService: deps.services.placeService,
      planService: deps.services.planService,
      proposalService: deps.services.proposalService,
      ...(deps.now ? { now: deps.now } : {}),
    },
    { tripId: trip.tripId, requesterId: trip.ownerId, request: scenario.request },
  );
  return { answer, requests: deps.counter.byHost() };
}

export interface BaselineScored {
  score: BaselineScore;
  /** Lookups for scoring: the evaluation's own requests, not the baseline's (D84). */
  lookupRequests: Record<string, number>;
  mapWaitMs: number;
}

/** Scores an answered question; throws if the map fails, so the runner can try again. */
export async function scoreBaselineFor(
  deps: EvalDeps,
  trip: Pick<ScenarioTrip, 'tripId'>,
  asked: BaselineAsked,
): Promise<BaselineScored | null> {
  if (asked.answer.status !== 'answered' || asked.answer.plan === null) return null;
  deps.counter.reset();
  const score = await scoreBaseline(
    { placeService: deps.services.placeService, planService: deps.services.planService },
    trip.tripId,
    asked.answer.plan,
  );
  return { score, lookupRequests: deps.counter.byHost(), mapWaitMs: deps.counter.mapWaitMs() };
}

/** See agentRetryReason. */
export function baselineRetryReason(answer: BaselineAnswer): string | null {
  if (
    answer.status === 'model_failed' &&
    answer.errorKind !== null &&
    QUOTA_KINDS.has(answer.errorKind)
  )
    return `Groq's quota ran out (${answer.errorKind}).`;
  return null;
}

export function baselineOutcome(
  scenario: Scenario,
  asked: BaselineAsked,
  scored: BaselineScored | null,
): ScenarioOutcome {
  const { answer } = asked;
  if (answer.status === 'answered' && scored === null)
    throw new Error(`The baseline's answer for ${scenario.id} has not been scored yet.`);
  const score = scored?.score ?? null;
  return {
    scenarioId: scenario.id,
    impossible: scenario.impossible,
    saidCannotBeDone: answer.plan?.cannotBeDone === true,
    placesNamed: score?.places.length ?? 0,
    placesNotFound: score?.places.filter((place) => !place.found).length ?? 0,
    planErrors: score?.report ? score.report.errors.map((issue) => issue.rule) : null,
    ending: answer.status,
    // A model call that returned a reply, as the agent's steps count them.
    steps: answer.usage ? 1 : 0,
    wallMs: answer.latencyMs,
    tokens: answer.usage ? answer.usage.inputTokens + answer.usage.outputTokens : null,
    // Its own requests only: the scoring lookups are the evaluation's.
    externalCalls: Object.values(asked.requests).reduce((sum, count) => sum + count, 0),
  };
}
