import type { PrismaClient } from '../db.ts';
import type { EventBus } from '../events/bus.ts';
import { Prisma, type AgentRun } from '../generated/prisma/client.ts';
import type { AgentRunStatus, AgentStopReason, AgentTrigger } from '../generated/prisma/enums.ts';
import { AppError } from '../http/errors.ts';
import type { Logger } from '../lib/logger.ts';
import type { RoutingProvider } from '../providers/routing.ts';
import type { WeatherProvider } from '../providers/weather.ts';
import type { PlaceService } from '../services/placeService.ts';
import { NO_REPLAN, type PlanService } from '../services/planService.ts';
import type { ProposalService } from '../services/proposalService.ts';
import { buildTripContext } from './context.ts';
import { createPlaceRefs } from './placeRefs.ts';
import { replanRequest, replanTrigger } from './replan.ts';
import type { LlmClient } from './llm.ts';
import { runAgentLoop, type LoopEnd, type RunTotals, type StepRecorder } from './loop.ts';
import { cleanText, initialMessages } from './prompt.ts';
import { AGENT_SETTINGS, type AgentSettings } from './settings.ts';
import { toolRegistry, type ToolRegistry } from './tools/index.ts';
import type { JsonValue } from './tools/tool.ts';

/*
 * Agent runs (PLAN.md section 9): start one in the background, record every step, tell
 * the trip's open pages about it, and stop it on request.
 *
 * POST /trips/:id/agent/runs answers 202 at once; the run goes on here. Runs live in this
 * process only (D5), so a run still marked running when the server starts was cut off,
 * and is marked failed (`server_restart`).
 */

export interface RunView {
  id: string;
  tripId: string;
  trigger: string;
  triggeredBy: string | null;
  status: AgentRunStatus;
  stopReason: AgentStopReason | null;
  error: string | null;
  stepsUsed: number;
  inputTokens: number;
  outputTokens: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface StepView {
  stepNo: number;
  kind: 'model' | 'tool';
  toolName: string | null;
  ok: boolean;
  latencyMs: number;
  args: unknown;
  result: unknown;
  reasoning: string | null;
  createdAt: string;
}

const agentUnavailable = () =>
  new AppError(
    503,
    'AGENT_UNAVAILABLE',
    'The planning assistant is not configured on this server.',
  );

const runActive = () =>
  new AppError(
    409,
    'RUN_ACTIVE',
    'The assistant is already working on this trip. Wait for it, or stop it.',
  );

const replanNotNeeded = () =>
  new AppError(
    409,
    'REPLAN_NOT_NEEDED',
    'The accepted plan has no errors and no weather alerts, so there is nothing to re-plan.',
  );

/** What starts a run: a member's request, or the Re-plan button (D78). */
export type RunRequest = { message: string } | { replan: true };

const dailyLimit = (scope: 'member' | 'app') =>
  new AppError(
    429,
    'AGENT_DAILY_LIMIT',
    scope === 'member'
      ? "You have used today's assistant runs. Please try again tomorrow."
      : "The app has used today's assistant runs. Please try again tomorrow.",
  );

const STATUS_OF: Record<LoopEnd['reason'] | 'internal_error', AgentRunStatus> = {
  finished: 'succeeded',
  replied: 'succeeded',
  user_stop: 'stopped',
  step_limit: 'failed',
  time_limit: 'failed',
  token_limit: 'failed',
  llm_error: 'failed',
  server_shutdown: 'failed',
  internal_error: 'failed',
};

function errorText(end: LoopEnd, settings: AgentSettings): string | null {
  switch (end.reason) {
    case 'step_limit':
      return `Reached the limit of ${settings.maxSteps} model replies.`;
    case 'time_limit':
      return `Reached the time limit of ${Math.round(settings.timeLimitMs / 1000)} s.`;
    case 'token_limit':
      return `Reached the limit of ${settings.maxOutputTokensPerRun} output tokens.`;
    case 'server_shutdown':
      return 'The server stopped while the run was in progress.';
    case 'llm_error':
      return end.error ?? 'The language model service failed.';
    default:
      return null;
  }
}

/** Everything stored as JSON is bounded: model output has no size limit of its own. */
function boundedJson(value: JsonValue, maxChars = 16_000): Prisma.InputJsonValue {
  const text = JSON.stringify(value);
  if (text.length <= maxChars) return JSON.parse(text) as Prisma.InputJsonValue;
  return { truncated: true, preview: text.slice(0, 4_000) };
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function toRunView(run: AgentRun): RunView {
  return {
    id: run.id,
    tripId: run.tripId,
    trigger: run.trigger,
    triggeredBy: run.triggeredById,
    status: run.status,
    stopReason: run.stopReason,
    error: run.error,
    stepsUsed: run.stepsUsed,
    inputTokens: run.inputTokens,
    outputTokens: run.outputTokens,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

/** A run with every recorded step, in order (GET /agent/runs/:id, npm run agent:steps). */
export async function readRun(
  prisma: PrismaClient,
  runId: string,
): Promise<RunView & { steps: StepView[] }> {
  const run = await prisma.agentRun.findUniqueOrThrow({
    where: { id: runId },
    include: { steps: { orderBy: { stepNo: 'asc' } } },
  });
  return {
    ...toRunView(run),
    steps: run.steps.map((step) => ({
      stepNo: step.stepNo,
      kind: step.kind,
      toolName: step.toolName,
      ok: step.ok,
      latencyMs: step.latencyMs,
      args: step.args,
      result: step.resultSummary,
      reasoning: step.reasoning,
      createdAt: step.createdAt.toISOString(),
    })),
  };
}

/** Any fixed number: it names the lock that serialises the daily-limit checks. */
const DAILY_LIMIT_LOCK = 4_204_001;

export interface AgentRunnerDeps {
  prisma: PrismaClient;
  /** Null when no language model is configured: starting a run then answers 503. */
  llm: LlmClient | null;
  placeService: Pick<PlaceService, 'searchPlaces'>;
  planService: Pick<PlanService, 'createDraftPlan' | 'getPlan' | 'replanStatus'>;
  proposalService: Pick<ProposalService, 'createProposal' | 'recentProposals'>;
  routing: RoutingProvider;
  weather: WeatherProvider;
  events: Pick<EventBus, 'publish'>;
  logger: Logger;
  settings?: AgentSettings;
  tools?: ToolRegistry;
  now?: () => Date;
}

export function createAgentRunner(deps: AgentRunnerDeps) {
  const { prisma, llm, events, logger } = deps;
  const settings = deps.settings ?? AGENT_SETTINGS;
  const tools = deps.tools ?? toolRegistry();
  const now = deps.now ?? (() => new Date());
  /** Runs in progress in this process. */
  const active = new Map<
    string,
    { tripId: string; controller: AbortController; done: Promise<void> }
  >();

  function recorderFor(runId: string, tripId: string): StepRecorder {
    const counters = (totals: RunTotals) => ({
      stepsUsed: totals.stepsUsed,
      inputTokens: totals.inputTokens,
      outputTokens: totals.outputTokens,
    });
    return {
      async modelStep(step) {
        const reply = step.reply;
        const summary: JsonValue = reply
          ? {
              finishReason: reply.finishReason,
              toolCalls: reply.toolCalls.map((call) => call.name),
              content: reply.content === null ? null : cleanText(reply.content, 2_000),
              usage: { ...reply.usage },
              ...(reply.waitedMs ? { waitedMs: reply.waitedMs } : {}),
            }
          : { error: { ...step.error } };
        const reasoning = reply?.reasoning
          ? cleanText(reply.reasoning, settings.reasoningCharsKept)
          : null;
        await prisma.$transaction([
          prisma.agentStep.create({
            data: {
              runId,
              stepNo: step.stepNo,
              kind: 'model',
              ok: step.ok,
              latencyMs: step.latencyMs,
              resultSummary: boundedJson(summary),
              reasoning: reasoning === '' ? null : reasoning,
            },
          }),
          prisma.agentRun.update({ where: { id: runId }, data: counters(step.totals) }),
        ]);
        events.publish(tripId, {
          type: 'run.step',
          data: { runId, stepNo: step.stepNo, kind: 'model', toolName: null, ok: step.ok },
        });
      },
      async toolStep(step) {
        await prisma.agentStep.create({
          data: {
            runId,
            stepNo: step.stepNo,
            kind: 'tool',
            toolName: step.toolName.slice(0, 100),
            args: boundedJson(step.args),
            resultSummary: boundedJson(step.result),
            ok: step.ok,
            latencyMs: step.latencyMs,
          },
        });
        events.publish(tripId, {
          type: 'run.step',
          data: {
            runId,
            stepNo: step.stepNo,
            kind: 'tool',
            toolName: step.toolName.slice(0, 100),
            ok: step.ok,
          },
        });
      },
    };
  }

  /** Marks the run ended, unless something else (a stop, a restart) already did. */
  async function finishRun(
    run: { id: string; tripId: string },
    end: LoopEnd | { reason: 'internal_error' },
    totals: RunTotals | null,
  ) {
    const status = STATUS_OF[end.reason];
    const summary = 'summary' in end && end.summary ? cleanText(end.summary, 4_000) : null;
    const error =
      end.reason === 'internal_error'
        ? 'An internal error stopped the run.'
        : errorText(end, settings);

    const updated = await prisma.$transaction(async (tx) => {
      const { count } = await tx.agentRun.updateMany({
        where: { id: run.id, status: 'running' },
        data: {
          status,
          stopReason: end.reason,
          error,
          finishedAt: now(),
          ...(totals ?? {}),
        },
      });
      if (count === 1 && summary) {
        await tx.tripMessage.create({
          data: { tripId: run.tripId, role: 'agent', content: summary, runId: run.id },
        });
      }
      return count === 1;
    });
    if (updated) {
      events.publish(run.tripId, {
        type: 'run.finished',
        data: { runId: run.id, status, stopReason: end.reason },
      });
    }
  }

  async function execute(
    run: { id: string; tripId: string; requesterId: string; message: string },
    llmClient: LlmClient,
    signal: AbortSignal,
  ) {
    let outcome: { end: LoopEnd; totals: RunTotals };
    try {
      const today = now();
      // One list per run, shared by the first message and every tool call (D61).
      const placeRefs = createPlaceRefs();
      const { context, labels } = await buildTripContext(
        prisma,
        deps.planService,
        deps.proposalService,
        run.tripId,
        today,
        placeRefs,
      );
      outcome = await runAgentLoop(
        initialMessages(context, {
          label: labels.get(run.requesterId) ?? 'a member',
          text: run.message,
        }),
        {
          tripId: run.tripId,
          runId: run.id,
          today,
          prisma,
          placeService: deps.placeService,
          planService: deps.planService,
          proposalService: deps.proposalService,
          routing: deps.routing,
          weather: deps.weather,
          placeRefs,
        },
        { llm: llmClient, tools, recorder: recorderFor(run.id, run.tripId), settings, signal },
      );
    } catch (error) {
      // The trip was deleted while the run worked: its last write found nothing (D72).
      if ((await prisma.agentRun.count({ where: { id: run.id } })) === 0) {
        logger.info('agent run ended: its trip was deleted', { runId: run.id });
        return;
      }
      // Our bug or a database failure. The details go to the log, never prompts or text.
      logger.error('agent run failed', {
        runId: run.id,
        error: error instanceof Error ? { name: error.name, stack: error.stack } : String(error),
      });
      await finishRun(run, { reason: 'internal_error' }, null);
      return;
    }
    await finishRun(run, outcome.end, outcome.totals);
    logger.info('agent run ended', {
      runId: run.id,
      model: llmClient.model,
      reason: outcome.end.reason,
      ...outcome.totals,
    });
  }

  /**
   * Starts a run for a member's request and returns at once; the run continues in the
   * background. Daily limits are checked under a lock, so two requests at the same moment
   * cannot both take the last run of the day.
   */
  async function startRun(input: { tripId: string; userId: string; request: RunRequest }) {
    if (!llm) throw agentUnavailable();
    const dayStart = startOfUtcDay(now());

    // A re-plan is worked out from the trip as it is now (D76): its request and trigger too.
    let message: string;
    let trigger: AgentTrigger = 'user_request';
    if ('replan' in input.request) {
      const status =
        (await deps.planService.replanStatus([input.tripId])).get(input.tripId) ?? NO_REPLAN;
      if (!status.needed) throw replanNotNeeded();
      message = replanRequest(status);
      trigger = replanTrigger(status);
    } else {
      message = input.request.message;
    }

    let run;
    try {
      run = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${DAILY_LIMIT_LOCK}::bigint)`;
        const mine = await tx.agentRun.count({
          where: { triggeredById: input.userId, startedAt: { gte: dayStart } },
        });
        if (mine >= settings.runsPerUserPerDay) throw dailyLimit('member');
        const all = await tx.agentRun.count({ where: { startedAt: { gte: dayStart } } });
        if (all >= settings.runsPerDay) throw dailyLimit('app');

        const created = await tx.agentRun.create({
          data: { tripId: input.tripId, triggeredById: input.userId, trigger },
        });
        await tx.tripMessage.create({
          data: {
            tripId: input.tripId,
            userId: input.userId,
            role: 'user',
            content: message,
            runId: created.id,
          },
        });
        return created;
      });
    } catch (error) {
      // The partial unique index: this trip already has a running run.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw runActive();
      }
      throw error;
    }

    const controller = new AbortController();
    const done = execute(
      { id: run.id, tripId: run.tripId, requesterId: input.userId, message },
      llm,
      controller.signal,
    )
      .catch((error: unknown) => {
        // finishRun itself failed (database down). The run stays "running" until restart.
        logger.error('agent run could not be closed', {
          runId: run.id,
          error: error instanceof Error ? { name: error.name, stack: error.stack } : String(error),
        });
      })
      .finally(() => active.delete(run.id));
    active.set(run.id, { tripId: run.tripId, controller, done });
    events.publish(run.tripId, { type: 'run.started', data: { runId: run.id } });
    return toRunView(run);
  }

  const getRun = (runId: string) => readRun(prisma, runId);

  /**
   * The stop button. A run in this process is aborted and closes itself; one that is not
   * (cut off by a crash) is closed here. Stopping an ended run changes nothing.
   */
  async function stopRun(runId: string): Promise<RunView> {
    const running = active.get(runId);
    if (running) {
      running.controller.abort('user_stop');
      await running.done;
    } else {
      const run = await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } });
      if (run.status === 'running') {
        await finishRun(run, { reason: 'user_stop' }, null);
      }
    }
    return toRunView(await prisma.agentRun.findUniqueOrThrow({ where: { id: runId } }));
  }

  /**
   * After trips are deleted: stop their runs still working in this process, so they make no
   * more model calls. Their rows went with the trip, so each closes without recording
   * anything (D72). Waits until they have.
   */
  async function stopDeletedTripRuns(tripIds: readonly string[]): Promise<void> {
    const ids = new Set(tripIds);
    const runs = [...active.values()].filter((run) => ids.has(run.tripId));
    for (const run of runs) run.controller.abort('trip_deleted');
    await Promise.allSettled(runs.map((run) => run.done));
  }

  /** At startup: runs left "running" by a previous process were cut off (PLAN.md section 9). */
  async function recoverStaleRuns(): Promise<number> {
    const { count } = await prisma.agentRun.updateMany({
      where: { status: 'running' },
      data: {
        status: 'failed',
        stopReason: 'server_restart',
        error: 'The server restarted while the run was in progress.',
        finishedAt: now(),
      },
    });
    if (count > 0) logger.warn('marked interrupted agent runs as failed', { count });
    return count;
  }

  /** At shutdown: stop every run and wait (briefly) for each to record how it ended. */
  async function shutdown(waitMs = 5_000): Promise<void> {
    const runs = [...active.values()];
    for (const run of runs) run.controller.abort('server_shutdown');
    await Promise.race([
      Promise.allSettled(runs.map((run) => run.done)),
      new Promise((resolve) => setTimeout(resolve, waitMs).unref()),
    ]);
  }

  /** Resolves when every run in progress has ended (tests use this). */
  async function idle(): Promise<void> {
    await Promise.allSettled([...active.values()].map((run) => run.done));
  }

  return {
    enabled: llm !== null,
    startRun,
    getRun,
    stopRun,
    stopDeletedTripRuns,
    recoverStaleRuns,
    shutdown,
    idle,
  };
}

export type AgentRunner = ReturnType<typeof createAgentRunner>;
