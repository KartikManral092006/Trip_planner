import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_SETTINGS } from '../server/src/agent/settings.ts';
import { buildUserAgent } from '../server/src/config.ts';
import { createPrismaClient, type PrismaClient } from '../server/src/db.ts';
import { createLogger } from '../server/src/lib/logger.ts';
import { appVersion } from '../server/src/lib/version.ts';
// The injection run answers from the recorded map, never the live one (D87).
import { createRecordedPlaceProvider } from '../server/tests/helpers/recordedPlaces.ts';
import { type EvalConfig, EvalConfigError, loadEvalConfig, requireModel } from './config.ts';
import { acquireEvalLock, applyMigrations, ensureDatabase } from './database.ts';
import { type HumanFiles, loadHumanData } from './humanFiles.ts';
import {
  createPlantingProvider,
  REAL_RUN_CASE,
  recordingLlm,
  runInjectionCase,
} from './injectionCases.ts';
import {
  buildInjectionRecord,
  checkLines,
  existingInjectionRecord,
  writeInjectionRecord,
} from './injectionRun.ts';
import { createEvalClients, evalAgentSettings } from './providers.ts';
import { buildReport, writeReport } from './report.ts';
import { changedScenarios, createResultsStore, type ResultsStore, stateOf } from './results.ts';
import { agentRunsToday, runDay, scenarioOrder } from './runDay.ts';
import { createEvalServices } from './runScenario.ts';
import { loadScenarios, type Scenario } from './scenarios.ts';
import {
  drawSheets,
  loadPlaceLinks,
  loadRatedPlans,
  readSheetKey,
  renderPlaceSheet,
  renderRatingSheet,
  unfinishedScenarios,
  writeSheetKey,
} from './sheets.ts';

/*
 * The evaluation's command (D85):
 *
 *   npm run eval                 one day's work, then the report
 *   npm run eval -- --check      checks the setup and shows today's plan; sends nothing
 *   npm run eval -- --report     rebuilds the report from the saved results only
 *   npm run eval -- --sheets     draws the human's rating and place check sheets, once, from
 *                                the finished evaluation (D86); later, writes them again
 *   npm run eval -- --injection-run
 *                                the one injection run against the real model (D87): one
 *                                of the day's agent runs; made once
 *   --scenarios <file>           another scenario file (default eval/scenarios.json)
 *
 * Run it once a day: each run does at most that day's agent runs (D57) and stops.
 */

const EVAL_DIR = import.meta.dirname;
const RESULTS_DIR = path.join(EVAL_DIR, 'results');
const RUNS_DIR = path.join(RESULTS_DIR, 'runs');
const DEFAULT_SCENARIOS = path.join(EVAL_DIR, 'scenarios.json');
const KEY_FILE = path.join(RESULTS_DIR, 'sheet-key.json');
const RATING_SHEET = path.join(RESULTS_DIR, 'rating-sheet.md');
const PLACE_SHEET = path.join(RESULTS_DIR, 'place-check-sheet.md');
// The human writes these two from the sheets; the evaluation only reads them.
const HUMAN_FILES: HumanFiles = {
  key: KEY_FILE,
  ratings: path.join(EVAL_DIR, 'human_ratings.csv'),
  placeChecks: path.join(EVAL_DIR, 'place_checks.csv'),
};

const USAGE = `Usage: npm run eval [-- --check | --report | --sheets | --injection-run] [--scenarios <file>]
  (no option)       do one day's work, then write the report
  --check           check the setup and show today's plan; nothing is sent to Groq or the map
  --report          rebuild the report from the saved results only
  --sheets          draw the rating and place check sheets once the evaluation has finished
  --injection-run   the one injection run against the real model (uses one agent run)`;

type Mode = 'run' | 'check' | 'report' | 'sheets' | 'injection';
const MODES: Record<string, Mode> = {
  '--check': 'check',
  '--report': 'report',
  '--sheets': 'sheets',
  '--injection-run': 'injection',
};

function parseArgs(argv: string[]): { mode: Mode; scenarios: string } | { error: string } {
  let mode: Mode = 'run';
  let scenarios = DEFAULT_SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const chosen = arg === undefined ? undefined : MODES[arg];
    if (chosen !== undefined) {
      if (mode !== 'run') return { error: 'Choose one mode only.' };
      mode = chosen;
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

  // The injection run uses its own trips (D87), not the scenario file.
  let scenarios: Scenario[] = [];
  if (args.mode !== 'injection') {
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
    scenarios = parsed.scenarios;
  }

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

    if (args.mode === 'sheets') return await makeSheets(scenarios, store, evalPrisma);

    if (args.mode === 'injection') return await injectionRun(config, evalPrisma, mainPrisma);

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
  scenarios: readonly Scenario[],
  store: ResultsStore,
  model: string | null,
): number {
  const human = loadHumanData(HUMAN_FILES);
  if (!human.ok) {
    complain(`No report was written. Fix these first:\n  ${human.problems.join('\n  ')}`);
    return 1;
  }
  const report = buildReport({
    scenarios,
    results: store.all(),
    generatedAt: new Date(),
    model,
    human: human.value,
  });
  const files = writeReport(RESULTS_DIR, report);
  say(`Report: ${path.relative(process.cwd(), files.markdown)} and .json.`);
  return 0;
}

/** Draws the sheets once (D86), or writes them again from the key without drawing again. */
async function makeSheets(
  scenarios: readonly Scenario[],
  store: ResultsStore,
  prisma: PrismaClient,
): Promise<number> {
  const results = store.all();
  let key = readSheetKey(KEY_FILE);
  if (key === null) {
    const unfinished = unfinishedScenarios(scenarios, results);
    if (unfinished.length > 0) {
      complain(
        `The sheets are drawn once, from the finished evaluation. Still to finish: ` +
          `${unfinished.length} scenario(s) (${unfinished.slice(0, 5).join(', ')}` +
          `${unfinished.length > 5 ? ', …' : ''}).`,
      );
      return 1;
    }
    key = drawSheets({ scenarios, results, createdAt: new Date() });
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeSheetKey(KEY_FILE, key);
    say(
      `Drew ${key.ratings.length} plans to rate (from ${key.eligible.scenarios} scenarios with ` +
        `both plans) and ${key.places.length} places to check.`,
    );
  } else {
    say(`The sheets were drawn on ${key.createdAt.slice(0, 10)}; writing them again from the key.`);
  }
  const plans = await loadRatedPlans(prisma, key, results);
  const links = await loadPlaceLinks(prisma, key);
  writeFileSync(RATING_SHEET, renderRatingSheet(key, scenarios, plans));
  writeFileSync(PLACE_SHEET, renderPlaceSheet(key, links));
  const relative = (file: string) => path.relative(process.cwd(), file);
  say(
    [
      `Rating sheet: ${relative(RATING_SHEET)}; write the ratings in ${relative(HUMAN_FILES.ratings)}.`,
      `Place check sheet: ${relative(PLACE_SHEET)}; write the verdicts in ${relative(HUMAN_FILES.placeChecks)}.`,
      `Do not open ${relative(KEY_FILE)} until every plan is rated: it says which system made each.`,
    ].join('\n'),
  );
  return 0;
}

/** The one injection run against the real model (D87). */
async function injectionRun(
  config: EvalConfig,
  prisma: PrismaClient,
  mainPrisma: PrismaClient,
): Promise<number> {
  const existing = existingInjectionRecord(RESULTS_DIR);
  if (existing !== null) {
    complain(
      `The injection run is already recorded (eval/results/${existing}). It is made once; ` +
        'remove that file to make it again.',
    );
    return 1;
  }
  const { groqApiKey, model } = requireModel(config);
  const now = new Date();
  const runs = await agentRunsToday({ evalPrisma: prisma, mainPrisma, now });
  if (runs.evaluation + runs.app >= AGENT_SETTINGS.runsPerDay) {
    complain(
      `No agent run is left today (UTC): ${runs.evaluation} by the evaluation and ` +
        `${runs.app} by the app, of ${AGENT_SETTINGS.runsPerDay} (D57).`,
    );
    return 1;
  }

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
  // The map answers from recordings, with the planted places first (decided by the
  // human): no request goes to Nominatim.
  const places = createPlantingProvider(createRecordedPlaceProvider());
  const llm = recordingLlm(clients.llm);
  const settings = evalAgentSettings();
  const services = createEvalServices({
    prisma,
    providers: { ...clients.providers, places },
    llm,
    logger,
    agentSettings: settings,
  });
  await services.agentRunner.recoverStaleRuns();
  const onInterrupt = () => {
    complain('Stopping the injection run; nothing is recorded.');
    void services.agentRunner.shutdown();
  };
  process.on('SIGINT', onInterrupt);
  try {
    say(`Running the injection case "${REAL_RUN_CASE.id}" against ${model}. This takes minutes.`);
    const { evidence, checks } = await runInjectionCase(
      {
        prisma,
        services,
        llm,
        counter: clients.counter,
        places,
        settings,
        today: now.toISOString().slice(0, 10),
        label: `injection-${now.getTime()}`,
        extraSecrets: [groqApiKey, config.orsApiKey ?? ''].filter((key) => key !== ''),
      },
      REAL_RUN_CASE,
    );
    if (evidence.record.stopReason === 'server_shutdown') {
      complain('The run was stopped; nothing is recorded.');
      return 1;
    }
    mkdirSync(RESULTS_DIR, { recursive: true });
    const file = writeInjectionRecord(
      RESULTS_DIR,
      buildInjectionRecord({ evidence, checks, model, recordedAt: new Date() }),
    );
    say(
      [
        `The run ended: ${evidence.record.stopReason}.`,
        ...checkLines(checks),
        `Recorded in ${path.relative(process.cwd(), file)}.`,
      ].join('\n'),
    );
    return 0;
  } finally {
    process.off('SIGINT', onInterrupt);
  }
}
