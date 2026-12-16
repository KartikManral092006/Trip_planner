import { AGENT_SETTINGS } from '../server/src/agent/settings.ts';
import type { PrismaClient } from '../server/src/db.ts';
import { ProviderError } from '../server/src/providers/errors.ts';
import { seededRandom } from './metrics.ts';
import {
  type AgentAttempt,
  type BaselineAttempt,
  changedScenarios,
  type ResultsStore,
  type ScenarioResults,
  scenarioHash,
  stateOf,
} from './results.ts';
import {
  agentRetryReason,
  askBaselineFor,
  baselineRetryReason,
  createTripFor,
  type EvalDeps,
  runAgent,
  scoreBaselineFor,
} from './runScenario.ts';
import type { Scenario } from './scenarios.ts';
import type { ScenarioTrip } from './setupScenario.ts';

/*
 * One day of the evaluation (D85). Unfinished work comes first (an answer to score, an
 * attempt to retry), then new scenarios in a fixed shuffled order, each run by the
 * baseline and then the agent on the same day, while the day still has an agent run left
 * (D57: 2 a day, counting the app's own runs, since both use the same Groq quota).
 *
 * The day ends early when Groq's quota runs out, the map service fails, or the human
 * presses Ctrl-C; whatever was done is saved first.
 */

/** The scenario order's seed, recorded in the report. */
export const ORDER_SEED = 20_261_216;

/**
 * The scenarios in a fixed shuffled order, so partial results mix easy, tight and
 * impossible ones. Sorted first, so the order does not depend on the file's.
 */
export function scenarioOrder(ids: readonly string[], seed: number = ORDER_SEED): string[] {
  const order = [...ids].sort();
  const random = seededRandom(seed);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const swap = order[i] as string;
    order[i] = order[j] as string;
    order[j] = swap;
  }
  return order;
}

export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/** Agent runs started today (UTC) in the evaluation and in the app. */
export async function agentRunsToday(deps: {
  evalPrisma: PrismaClient;
  mainPrisma: PrismaClient;
  now: Date;
}): Promise<{ evaluation: number; app: number }> {
  const since = new Date(`${utcDay(deps.now)}T00:00:00.000Z`);
  const count = (prisma: PrismaClient) =>
    prisma.agentRun.count({ where: { startedAt: { gte: since } } });
  const evaluation = await count(deps.evalPrisma);
  // The same database for both (as in tests): its runs are counted once.
  const app = deps.mainPrisma === deps.evalPrisma ? 0 : await count(deps.mainPrisma);
  return { evaluation, app };
}

export interface DayDeps extends EvalDeps {
  /** The app's database, for its runs today. */
  mainPrisma: PrismaClient;
  store: ResultsStore;
  log: (line: string) => void;
  /** Agent runs a day for the app and the evaluation together (D57). */
  runsPerDay?: number;
  /** True once the human pressed Ctrl-C: no new attempt starts. */
  stopRequested?: () => boolean;
}

export interface DaySummary {
  day: string;
  runsBefore: { evaluation: number; app: number };
  agentRunsStarted: number;
  /** One line per thing done, in order. */
  done: string[];
  /** Why the day ended before its work was finished; null when it was not cut short. */
  stoppedBecause: string | null;
}

const tripOf = (trip: ScenarioTrip): AgentAttempt['trip'] => ({
  tripId: trip.tripId,
  ownerId: trip.ownerId,
  startDate: trip.startDate,
  endDate: trip.endDate,
});

/** An attempt left without a result: the evaluation stopped before it was read back. */
const INTERRUPTED = 'The evaluation stopped before the attempt was read back.';
function closeInterrupted(attempts: (AgentAttempt | BaselineAttempt)[]) {
  const last = attempts.at(-1);
  const unfinished = last && ('record' in last ? last.record === null : last.asked === null);
  if (last && unfinished && last.retryReason === null) last.retryReason = INTERRUPTED;
}

export async function runDay(deps: DayDeps, scenarios: readonly Scenario[]): Promise<DaySummary> {
  const { store, log } = deps;
  const changed = changedScenarios(scenarios, store);
  if (changed.length > 0)
    throw new Error(
      `These scenarios were edited after they ran: ${changed.join(', ')}. To run the new ` +
        `version, remove their files from ${store.dir} (their earlier results go with them).`,
    );

  const nowDate = (deps.now ?? (() => new Date()))();
  const day = utcDay(nowDate);
  const runsBefore = await agentRunsToday({
    evalPrisma: deps.prisma,
    mainPrisma: deps.mainPrisma,
    now: nowDate,
  });
  const runsPerDay = deps.runsPerDay ?? AGENT_SETTINGS.runsPerDay;
  let agentRunsLeft = Math.max(0, runsPerDay - runsBefore.evaluation - runsBefore.app);
  const stopRequested = deps.stopRequested ?? (() => false);
  const summary: DaySummary = {
    day,
    runsBefore,
    agentRunsStarted: 0,
    done: [],
    stoppedBecause: null,
  };
  const note = (line: string) => {
    summary.done.push(line);
    log(line);
  };
  const byId = new Map(scenarios.map((scenario) => [scenario.id, scenario]));

  for (const id of scenarioOrder([...byId.keys()])) {
    if (stopRequested()) {
      summary.stoppedBecause = 'Stopped by the human (Ctrl-C).';
      break;
    }
    const scenario = byId.get(id) as Scenario;
    const results: ScenarioResults = store.read(id) ?? {
      scenarioId: id,
      scenarioHash: scenarioHash(scenario),
      agent: [],
      baseline: [],
    };
    const agentPending = stateOf(results, 'agent') !== 'done';
    const baseline = stateOf(results, 'baseline');
    if (!agentPending && baseline === 'done') continue;
    // A new attempt pairs with the agent's run of the same day, unless the agent is done.
    const mayAsk = !agentPending || agentRunsLeft > 0;

    try {
      if (baseline === 'needs_score') {
        const attempt = results.baseline.at(-1) as BaselineAttempt;
        const asked = attempt.asked as NonNullable<BaselineAttempt['asked']>;
        attempt.scored = await scoreBaselineFor(deps, attempt.trip, asked);
        store.write(results);
        note(`${id} baseline: scored (${attempt.scored?.score.status ?? 'nothing to score'})`);
      } else if (baseline !== 'done' && mayAsk) {
        closeInterrupted(results.baseline);
        const trip = await createTripFor(deps, scenario, 'baseline', results.baseline.length + 1);
        const attempt: BaselineAttempt = {
          attempt: results.baseline.length + 1,
          day,
          startedAt: new Date().toISOString(),
          trip: tripOf(trip),
          retryReason: null,
          asked: null,
          scored: null,
        };
        results.baseline.push(attempt);
        store.write(results);
        attempt.asked = await askBaselineFor(deps, scenario, trip);
        attempt.retryReason = baselineRetryReason(attempt.asked.answer);
        store.write(results);
        if (attempt.retryReason !== null) {
          note(`${id} baseline: not counted, retried later: ${attempt.retryReason}`);
          summary.stoppedBecause = attempt.retryReason;
          break;
        }
        attempt.scored = await scoreBaselineFor(deps, trip, attempt.asked);
        store.write(results);
        note(
          `${id} baseline: ${attempt.asked.answer.status}` +
            (attempt.scored ? `, ${attempt.scored.score.status}` : ''),
        );
      }
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      // Saved above; the answer is scored on a later day without asking again.
      summary.stoppedBecause = `The ${error.provider} service failed (${error.kind}): ${error.message}`;
      note(`${id} baseline: scoring stopped, tried again next time`);
      break;
    }

    if (!agentPending || agentRunsLeft === 0) continue;
    if (stopRequested()) {
      summary.stoppedBecause = 'Stopped by the human (Ctrl-C).';
      break;
    }
    closeInterrupted(results.agent);
    const trip = await createTripFor(deps, scenario, 'agent', results.agent.length + 1);
    const attempt: AgentAttempt = {
      attempt: results.agent.length + 1,
      day,
      startedAt: new Date().toISOString(),
      trip: tripOf(trip),
      retryReason: null,
      record: null,
    };
    results.agent.push(attempt);
    store.write(results);
    agentRunsLeft -= 1;
    summary.agentRunsStarted += 1;
    attempt.record = await runAgent(deps, scenario, trip);
    attempt.retryReason = agentRetryReason(attempt.record);
    store.write(results);
    if (attempt.retryReason !== null) {
      note(`${id} agent: not counted, retried later: ${attempt.retryReason}`);
      summary.stoppedBecause = attempt.retryReason;
      break;
    }
    note(`${id} agent: ${attempt.record.stopReason}`);
  }
  return summary;
}
