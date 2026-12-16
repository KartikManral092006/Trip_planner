import { existsSync } from 'node:fs';
import path from 'node:path';
import { AGENT_SETTINGS } from '../server/src/agent/settings.ts';
import { buildUserAgent } from '../server/src/config.ts';
import { createPrismaClient, type PrismaClient } from '../server/src/db.ts';
import { createLogger } from '../server/src/lib/logger.ts';
import { appVersion } from '../server/src/lib/version.ts';
import { EvalConfigError, loadEvalConfig, requireModel } from './config.ts';
import { acquireEvalLock, applyMigrations, ensureDatabase } from './database.ts';
import { createEvalClients } from './providers.ts';
import { buildReport, writeReport } from './report.ts';
import { changedScenarios, createResultsStore, stateOf } from './results.ts';
import { agentRunsToday, runDay, scenarioOrder } from './runDay.ts';
import { createEvalServices } from './runScenario.ts';
import { loadScenarios } from './scenarios.ts';

/*
 * The evaluation's command (D85):
 *
 *   npm run eval                 one day's work, then the report
 *   npm run eval -- --check      checks the setup and shows today's plan; sends nothing
 *   npm run eval -- --report     rebuilds the report from the saved results only
 *   --scenarios <file>           another scenario file (default eval/scenarios.json)
 *
 * Run it once a day: each run does at most that day's agent runs (D57) and stops.
 */

const EVAL_DIR = import.meta.dirname;
const RESULTS_DIR = path.join(EVAL_DIR, 'results');
const RUNS_DIR = path.join(RESULTS_DIR, 'runs');
const DEFAULT_SCENARIOS = path.join(EVAL_DIR, 'scenarios.json');

const USAGE = `Usage: npm run eval [-- --check | --report] [--scenarios <file>]
  (no option)   do one day's work, then write the report
  --check       check the setup and show today's plan; nothing is sent to Groq or the map
  --report      rebuild the report from the saved results only`;

type Mode = 'run' | 'check' | 'report';

function parseArgs(argv: string[]): { mode: Mode; scenarios: string } | { error: string } {
  let mode: Mode = 'run';
  let scenarios = DEFAULT_SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check' || arg === '--report') {
      if (mode !== 'run') return { error: 'Choose one of --check and --report.' };
      mode = arg === '--check' ? 'check' : 'report';
    } else if (arg === '--scenarios') {
      const value = argv[++i];
      if (value === undefined) return { error: '--scenarios needs a file.' };
      scenarios = path.resolve(value);
    } else {
      return { error: `Unknown option: ${arg ?? ''}` };
    }
  }
  return { mode, scenarios };
}

const say = (line: string) => process.stdout.write(`${line}\n`);
const complain = (line: string) => process.stderr.write(`${line}\n`);

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if ('error' in args) {
    complain(`${args.error}\n${USAGE}`);
    return 2;
  }

  let config;
  try {
    config = loadEvalConfig(process.env);
  } catch (error) {
    if (!(error instanceof EvalConfigError)) throw error;
    complain(error.message);
    return 1;
  }

  if (!existsSync(args.scenarios)) {
    complain(
      `${path.relative(process.cwd(), args.scenarios)} is missing. The human writes it ` +
        '(PLAN.md section 12); eval/scenarios.example.json shows the format.',
    );
    return 1;
  }
  const parsed = loadScenarios(args.scenarios);
  if (!parsed.ok) {
    complain(`The scenario file has problems:\n  ${parsed.problems.join('\n  ')}`);
    return 1;
  }
  const scenarios = parsed.scenarios;

  const mainPrisma = createPrismaClient(config.mainDatabaseUrl);
  const lock = await acquireEvalLock(config.mainDatabaseUrl);
  if (lock === null) {
    await mainPrisma.$disconnect();
    complain('Another evaluation is running (it holds the lock). Only one may run at a time.');
    return 1;
  }
  let evalPrisma: PrismaClient | undefined;
  try {
    const created = await ensureDatabase(config.evalDatabaseUrl, config.evalDatabaseName);
    applyMigrations(config.evalDatabaseUrl);
    say(`Database ${config.evalDatabaseName}: ${created ? 'created and migrated' : 'up to date'}.`);
    evalPrisma = createPrismaClient(config.evalDatabaseUrl);
    const store = createResultsStore(RUNS_DIR);

    if (args.mode === 'report') {
      return finishWithReport(scenarios, store, config.model ?? null);
    }

    if (args.mode === 'check') {
      const now = new Date();
      const runs = await agentRunsToday({ evalPrisma, mainPrisma, now });
      const left = Math.max(0, AGENT_SETTINGS.runsPerDay - runs.evaluation - runs.app);
      const pending = scenarioOrder(scenarios.map((scenario) => scenario.id)).filter((id) => {
        const results = store.read(id);
        return stateOf(results, 'agent') !== 'done' || stateOf(results, 'baseline') !== 'done';
      });
      const changed = changedScenarios(scenarios, store);
      say(
        [
          `Scenarios: ${scenarios.length} (${scenarios.filter((s) => s.impossible).length} impossible); ${scenarios.length - pending.length} finished.`,
          `Model: ${config.model ?? 'LLM_MODEL is not set'}; Groq key: ${config.groqApiKey ? 'set' : 'GROQ_API_KEY is not set'}.`,
          `Routing key: ${config.orsApiKey ? 'set' : 'not set: every travel time will be an estimate'}.`,
          `Agent runs today (UTC): ${runs.evaluation} by the evaluation, ${runs.app} by the app; ${left} left of ${AGENT_SETTINGS.runsPerDay}.`,
          `Next in order: ${pending.slice(0, 5).join(', ') || 'nothing left'}.`,
          ...(changed.length > 0
            ? [`Edited after they ran (the run will refuse): ${changed.join(', ')}.`]
            : []),
          'Nothing was sent to Groq or the map.',
        ].join('\n'),
      );
      return 0;
    }

    const changed = changedScenarios(scenarios, store);
    if (changed.length > 0) {
      complain(
        `These scenarios were edited after they ran: ${changed.join(', ')}. To run the new ` +
          `version, remove their files from ${path.relative(process.cwd(), RUNS_DIR)}.`,
      );
      return 1;
    }
    const { groqApiKey, model } = requireModel(config);
    const logger = createLogger();
    const clients = createEvalClients({
      mainPrisma,
      logger,
      userAgent: buildUserAgent(
        { APP_NAME: config.appName, CONTACT_EMAIL: config.contactEmail },
        appVersion(),
      ),
      orsApiKey: config.orsApiKey,
      groqApiKey,
      model,
    });
    const services = createEvalServices({
      prisma: evalPrisma,
      providers: clients.providers,
      llm: clients.llm,
      logger,
    });
    // Runs left "running" by a stopped evaluation are closed (their attempts are retried).
    await services.agentRunner.recoverStaleRuns();

    let stopping = false;
    const onInterrupt = () => {
      if (stopping) process.exit(130);
      stopping = true;
      complain(
        'Stopping: the current attempt is saved and tried again next time. ' +
          'Press Ctrl-C again to quit at once.',
      );
      void services.agentRunner.shutdown();
    };
    process.on('SIGINT', onInterrupt);
    try {
      const summary = await runDay(
        {
          prisma: evalPrisma,
          services,
          llm: clients.llm,
          counter: clients.counter,
          mainPrisma,
          store,
          log: say,
          stopRequested: () => stopping,
        },
        scenarios,
      );
      say(
        `Day ${summary.day}: ${summary.agentRunsStarted} agent run(s) started; ` +
          (summary.stoppedBecause ? `stopped early: ${summary.stoppedBecause}` : 'done for today.'),
      );
    } finally {
      process.off('SIGINT', onInterrupt);
    }
    return finishWithReport(scenarios, store, model);
  } catch (error) {
    if (!(error instanceof EvalConfigError)) throw error;
    complain(error.message);
    return 1;
  } finally {
    await evalPrisma?.$disconnect();
    await lock.release();
    await mainPrisma.$disconnect();
  }
}

function finishWithReport(
  scenarios: Parameters<typeof buildReport>[0]['scenarios'],
  store: ReturnType<typeof createResultsStore>,
  model: string | null,
): number {
  const report = buildReport({ scenarios, results: store.all(), generatedAt: new Date(), model });
  const files = writeReport(RESULTS_DIR, report);
  say(`Report: ${path.relative(process.cwd(), files.markdown)} and .json.`);
  return 0;
}
