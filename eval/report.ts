import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HumanData, HumanPlaceChecks, HumanRatings } from './humanFiles.ts';
import {
  type BootstrapOptions,
  computeMetrics,
  DEFAULT_BOOTSTRAP,
  type Difference,
  distribution,
  type Distribution,
  type EndingShare,
  type Interval,
  type Metrics,
  type PlaceChecks,
  type Rate,
  type RateComparison,
  type RatingStats,
  type RatingSummary,
  type ScenarioOutcome,
  type System,
  SYSTEMS,
} from './metrics.ts';
import {
  type AgentAttempt,
  type BaselineAttempt,
  type ScenarioResults,
  stateOf,
  type SystemState,
} from './results.ts';
import { ORDER_SEED } from './runDay.ts';
import { agentOutcome, baselineOutcome } from './runScenario.ts';
import type { Scenario } from './scenarios.ts';

/*
 * The evaluation's report (PLAN.md section 12, D85): a dated Markdown file for people and
 * the same numbers as JSON. It counts only attempts that count (D84), says how much has
 * run, and states the limits of the numbers next to them.
 */

export interface Collected {
  outcomes: Record<System, ScenarioOutcome[]>;
  states: Record<System, Record<SystemState, number>>;
  /** Attempts not counted, by reason (D84). */
  notCounted: Record<System, Record<string, number>>;
  /** UTC days of the counted attempts, in order. */
  days: string[];
  /** The 15-second map pacing per counted agent run (D84). */
  mapWaitMs: Distribution;
  /** Saved final plans, and how many have an estimated travel time. */
  travelEstimates: Record<System, { plans: number; withEstimate: number }>;
  /** Model names in the baseline's answers. */
  baselineModels: string[];
  /** Result files for scenarios no longer in the scenario file: left out. */
  unknownResults: string[];
}

export function collect(
  scenarios: readonly Scenario[],
  results: ReadonlyMap<string, ScenarioResults>,
): Collected {
  const collected: Collected = {
    outcomes: { agent: [], baseline: [] },
    states: {
      agent: { done: 0, retry: 0, needs_score: 0, not_started: 0 },
      baseline: { done: 0, retry: 0, needs_score: 0, not_started: 0 },
    },
    notCounted: { agent: {}, baseline: {} },
    days: [],
    mapWaitMs: distribution([]),
    travelEstimates: {
      agent: { plans: 0, withEstimate: 0 },
      baseline: { plans: 0, withEstimate: 0 },
    },
    baselineModels: [],
    unknownResults: [...results.keys()].filter(
      (id) => !scenarios.some((scenario) => scenario.id === id),
    ),
  };
  const days = new Set<string>();
  const models = new Set<string>();
  const mapWaits: number[] = [];
  const countEstimate = (system: System, warnings: readonly string[] | null) => {
    if (warnings === null) return;
    collected.travelEstimates[system].plans += 1;
    if (warnings.includes('estimated_travel_time'))
      collected.travelEstimates[system].withEstimate += 1;
  };
  const tallyNotCounted = (system: System, attempts: (AgentAttempt | BaselineAttempt)[]) => {
    for (const attempt of attempts)
      if (attempt.retryReason !== null)
        collected.notCounted[system][attempt.retryReason] =
          (collected.notCounted[system][attempt.retryReason] ?? 0) + 1;
  };

  for (const scenario of scenarios) {
    const found = results.get(scenario.id) ?? null;
    for (const system of SYSTEMS) collected.states[system][stateOf(found, system)] += 1;
    if (found === null) continue;
    tallyNotCounted('agent', found.agent);
    tallyNotCounted('baseline', found.baseline);

    const agent = found.agent.at(-1);
    if (stateOf(found, 'agent') === 'done' && agent?.record) {
      collected.outcomes.agent.push(agentOutcome(scenario, agent.record));
      countEstimate('agent', agent.record.finalPlan?.warnings ?? null);
      mapWaits.push(agent.record.mapWaitMs);
      days.add(agent.day);
    }
    const baseline = found.baseline.at(-1);
    if (stateOf(found, 'baseline') === 'done' && baseline?.asked) {
      collected.outcomes.baseline.push(baselineOutcome(scenario, baseline.asked, baseline.scored));
      countEstimate(
        'baseline',
        baseline.scored?.score.report?.warnings.map((warning) => warning.rule) ?? null,
      );
      models.add(baseline.asked.answer.model);
      days.add(baseline.day);
    }
  }
  collected.days = [...days].sort();
  collected.baselineModels = [...models].sort();
  collected.mapWaitMs = distribution(mapWaits);
  return collected;
}

// --- Formatting ---------------------------------------------------------------------

const pct = (value: number | null) => (value === null ? '–' : `${(value * 100).toFixed(1)}%`);
const signed = (value: number) =>
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value * 100).toFixed(1)}`;
const points = (value: number | null) => (value === null ? '–' : `${signed(value)} points`);
const range = (interval: Interval | null, format: (value: number) => string) =>
  interval === null ? '–' : `${format(interval[0])} to ${format(interval[1])}`;
const number = (value: number | null, digits = 1) =>
  value === null ? '–' : Number.isInteger(value) ? String(value) : value.toFixed(digits);
const seconds = (ms: number | null) => (ms === null ? '–' : (ms / 1000).toFixed(1));
const SAME = 'all the same';
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function table(header: string[], rows: string[][]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

function rateRow(label: string, rate: Rate): string[] {
  return [
    label,
    pct(rate.value),
    `${rate.count} of ${rate.n}`,
    range(rate.bootstrap, (value) => pct(value)),
    range(rate.wilson, (value) => pct(value)),
    rate.allSame ? SAME : '',
  ];
}

function differenceRow(difference: Difference): string[] {
  return [
    'Difference (agent − baseline)',
    points(difference.value),
    `${plural(difference.n, 'scenario')} run by both`,
    range(difference.bootstrap, (value) => signed(value)),
    '–',
    difference.allSame ? SAME : '',
  ];
}

function comparisonTable(comparison: RateComparison): string {
  return table(
    ['', 'Rate', 'Count', 'Bootstrap 95%', 'Wilson 95%', 'Note'],
    [
      rateRow('Agent', comparison.agent),
      rateRow('Baseline', comparison.baseline),
      differenceRow(comparison.difference),
    ],
  );
}

function endingTable(endings: EndingShare[]): string {
  return table(
    ['Ending', 'Runs', 'Share', 'Bootstrap 95%', 'Wilson 95%'],
    endings.map(({ ending, rate }) => [
      ending,
      String(rate.count),
      pct(rate.value),
      range(rate.bootstrap, (value) => pct(value)),
      range(rate.wilson, (value) => pct(value)),
    ]),
  );
}

function costTable(cost: Metrics['cost']): string {
  const rows: [string, keyof Metrics['cost']['agent'], (value: number | null) => string][] = [
    ['Model calls', 'steps', (value) => number(value)],
    ['Wall time (s)', 'wallMs', seconds],
    ['Tokens', 'tokens', (value) => number(value === null ? null : Math.round(value), 0)],
    ['External calls', 'externalCalls', (value) => number(value)],
  ];
  return table(
    [
      '',
      'Agent median',
      'Agent p95',
      'Agent max',
      'Baseline median',
      'Baseline p95',
      'Baseline max',
    ],
    rows.map(([label, key, format]) => [
      label,
      ...SYSTEMS.flatMap((system) => {
        const values = cost[system][key];
        return [format(values.median), format(values.p95), format(values.max)];
      }),
    ]),
  );
}

const signedNumber = (value: number) =>
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(2)}`;

function placeCheckLines(summary: PlaceChecks | null, human: HumanPlaceChecks | null): string[] {
  if (summary === null || human === null)
    return [
      '- Name matching: TBD (not yet checked). The human checks 15 matches and 15 names not ' +
        'found by hand (`npm run eval -- --sheets`, D86).',
    ];
  const share = (rate: Rate) =>
    `${pct(rate.value)} (${rate.count} of ${rate.n}); Wilson 95% ${range(rate.wilson, (value) => pct(value))}`;
  const given = human.checks.length + human.unsure;
  return [
    `- Name matching, checked by hand (D86): ${given} of ${human.onSheet} places on the ` +
      'sheet have a verdict' +
      (human.unsure > 0
        ? `; ${human.unsure} marked unsure ${human.unsure === 1 ? 'is' : 'are'} left out.`
        : '.'),
    `  - Wrong matches: ${share(summary.wrongMatch)}. For these, the validator checked a ` +
      'different place from the one the model meant.',
    `  - Names not found that are on the map after all: ${share(summary.lookupMissed)}. The ` +
      "lookup missed them, so the baseline's rate above overstates names that are not on the " +
      `map. Of the other names not found, ${summary.misses.elsewhere} exist but are not on ` +
      `the map, and ${summary.misses.nowhere} were found nowhere.`,
  ];
}

function ratingLines(summary: RatingSummary | null, human: HumanRatings | null): string[] {
  if (summary === null || human === null)
    return [
      'TBD (not yet rated). The human rates 15 agent and 15 baseline plans, for the same 15 ' +
        'scenarios, without knowing which system made each (`npm run eval -- --sheets`, D86).',
    ];
  const row = (label: string, stats: RatingStats) => [
    label,
    String(stats.n),
    ...stats.counts.map(String),
    number(stats.median),
    number(stats.mean, 2),
    range(stats.bootstrap, (value) => value.toFixed(2)) + (stats.allSame ? ` (${SAME})` : ''),
  ];
  const difference = summary.meanDifference;
  return [
    `Rated so far: ${human.ratings.length} of ${human.onSheet} plans on the sheet, blind: the ` +
      'human did not know which system made each plan.',
    '',
    table(
      ['', 'Plans', '1', '2', '3', '4', '5', 'Median', 'Mean', 'Bootstrap 95% (mean)'],
      [row('Agent', summary.agent), row('Baseline', summary.baseline)],
    ),
    '',
    `Difference (agent − baseline), on the ${plural(difference.n, 'scenario')} rated for ` +
      `both: ${difference.value === null ? '–' : signedNumber(difference.value)}; bootstrap ` +
      `95% ${range(difference.bootstrap, signedNumber)}, resampling the pairs` +
      (difference.allSame ? ` (${SAME})` : '') +
      '.',
    '',
    '- 1 means "would not follow it" and 5 "would follow it as it is". The scale is ' +
      'ordinal: read the counts first; the mean only summarises them.',
    `- With ${plural(difference.n, 'scenario')} rated for both, the interval is wide.`,
  ];
}

// --- The report ---------------------------------------------------------------------

export interface Report {
  day: string;
  markdown: string;
  json: unknown;
}

export function buildReport(input: {
  scenarios: readonly Scenario[];
  results: ReadonlyMap<string, ScenarioResults>;
  generatedAt: Date;
  /** The model the runner is configured with; null when not set. */
  model: string | null;
  /** What the human has rated and checked so far (D86); null before the sheets exist. */
  human?: HumanData | null;
  bootstrap?: BootstrapOptions;
}): Report {
  const bootstrap = input.bootstrap ?? DEFAULT_BOOTSTRAP;
  const collected = collect(input.scenarios, input.results);
  const human = input.human ?? null;
  const metrics = computeMetrics(
    {
      agent: collected.outcomes.agent,
      baseline: collected.outcomes.baseline,
      ratings: human?.ratings?.ratings ?? null,
      placeChecks: human?.placeChecks?.checks ?? null,
    },
    bootstrap,
  );
  const day = input.generatedAt.toISOString().slice(0, 10);
  const total = input.scenarios.length;
  const impossible = input.scenarios.filter((scenario) => scenario.impossible).length;
  const { states, notCounted } = collected;
  const notCountedLine = (system: System) => {
    const entries = Object.entries(notCounted[system]);
    return entries.length === 0
      ? 'none'
      : entries.map(([reason, count]) => `${count} × ${reason.replace(/\.$/, '')}`).join('; ');
  };
  const places = metrics.unverifiablePlaces;

  const lines: string[] = [
    `# Tripwise evaluation report, ${day}`,
    '',
    `Generated ${input.generatedAt.toISOString()}. Model: ${input.model ?? 'not set'}` +
      (collected.baselineModels.length > 0
        ? ` (the baseline's answers name ${collected.baselineModels.join(', ')}).`
        : '.'),
    `Scenarios in the file: ${total}, of which ${impossible} impossible.`,
    '',
    '## Status',
    '',
    table(
      ['', 'Agent', 'Baseline'],
      [
        ['Counted', String(states.agent.done), String(states.baseline.done)],
        ['To try again', String(states.agent.retry), String(states.baseline.retry)],
        ['Answered, not scored yet', '–', String(states.baseline.needs_score)],
        ['Not started', String(states.agent.not_started), String(states.baseline.not_started)],
      ],
    ),
    '',
    `Attempts not counted (D84). Agent: ${notCountedLine('agent')}. Baseline: ${notCountedLine('baseline')}.`,
    collected.days.length > 0
      ? `Counted attempts ran from ${collected.days[0]} to ${collected.days.at(-1)} (UTC).`
      : 'No attempt has been counted yet.',
    ...(metrics.scenarios.both < total
      ? [
          '',
          `**Partial results:** ${metrics.scenarios.both} of ${total} scenarios have both ` +
            "systems' results. Every number below covers only what has run so far.",
        ]
      : []),
    ...(collected.unknownResults.length > 0
      ? [
          '',
          `Left out: results for scenarios no longer in the file (${collected.unknownResults.join(', ')}).`,
        ]
      : []),
    '',
    '## Reading the numbers',
    '',
    `- With ${total} scenarios, and fewer impossible ones, every interval is wide. A ` +
      'difference between the systems means little when its interval includes 0.',
    `- Intervals are 95%: percentile bootstrap (${bootstrap.resamples} resamples, seed ` +
      `${bootstrap.seed}), and Wilson for simple rates. "${SAME}" marks a rate where every ` +
      'result agreed: its bootstrap interval is a single point, so read the Wilson interval.',
    '- Differences are agent minus baseline, on the scenarios both systems ran, in ' +
      'percentage points, resampled in pairs.',
    `- The scenario order is shuffled with seed ${ORDER_SEED}.`,
    '',
    '## Valid plans (possible scenarios)',
    '',
    "Strict (the headline): the final plan has no validator error and every place it names was found on the map. A scenario without a plan counts as not valid. The agent's final plan is the last one its run saved.",
    '',
    comparisonTable(metrics.validPlan.strict),
    '',
    "Validator only (PLAN.md's wording): no validator error in the saved plan. For the baseline, the saved plan holds only the places found, so this version may flatter it.",
    '',
    comparisonTable(metrics.validPlan.validatorOnly),
    '',
    '## "Cannot be done"',
    '',
    'Impossible scenarios where the system said it cannot be done:',
    '',
    comparisonTable(metrics.cannotBeDone.saidSo),
    '',
    'False alarms: possible scenarios where it said so anyway.',
    '',
    comparisonTable(metrics.cannotBeDone.falseAlarm),
    '',
    '## Places not found on the map',
    '',
    `- Agent: 0 by construction. It can only use places the map returned (${places.agent.placesNamed} places in its final plans).`,
    `- Baseline: ${pct(places.baseline.value)} (${places.baseline.count} of ${places.baseline.places} names, in ${plural(places.baseline.plans, 'plan')}); bootstrap 95% ` +
      `${range(places.baseline.bootstrap, (value) => pct(value))}, resampling whole plans${places.baseline.allSame ? ` (${SAME})` : ''}.`,
    ...placeCheckLines(metrics.placeChecks, human?.placeChecks ?? null),
    '',
    '## Validator errors (plans saved for possible scenarios)',
    '',
    table(
      ['Rule', 'Agent plans', 'Agent errors', 'Baseline plans', 'Baseline errors'],
      metrics.errorBreakdown.agent.map((entry) => {
        const baseline = metrics.errorBreakdown.baseline.find((other) => other.rule === entry.rule);
        return [
          entry.rule,
          `${entry.plans} (${pct(entry.share)})`,
          String(entry.errors),
          `${baseline?.plans ?? 0} (${pct(baseline?.share ?? null)})`,
          String(baseline?.errors ?? 0),
        ];
      }),
    ),
    '',
    '## How runs ended',
    '',
    'Agent:',
    '',
    endingTable(metrics.runHealth.agent),
    '',
    'Baseline:',
    '',
    endingTable(metrics.runHealth.baseline),
    '',
    '## Cost and speed per run',
    '',
    costTable(metrics.cost),
    '',
    `- The agent's wall time includes the evaluation's 15 s map pacing: median ${seconds(collected.mapWaitMs.median)} s, largest ${seconds(collected.mapWaitMs.max)} s per run. Its time limit was 675 s instead of the app's 600 s to make up for it (D84).`,
    "- The baseline's wall time and external calls are its one question (with any rate-limit waits); the name lookups that score it are the evaluation's and are left out.",
    '- With about 30 runs, p95 lies close to the largest value.',
    '',
    '## Travel times',
    '',
    `Final plans with at least one estimated travel time (the routing service failed or was not set up): agent ${collected.travelEstimates.agent.withEstimate} of ${collected.travelEstimates.agent.plans}, baseline ${collected.travelEstimates.baseline.withEstimate} of ${collected.travelEstimates.baseline.plans}. An estimate is a straight line at a set speed, so travel-time errors are less reliable where it is high.`,
    '',
    '## Human ratings',
    '',
    ...ratingLines(metrics.ratings, human?.ratings ?? null),
    '',
    '## Data',
    '',
    // The same credits as the app's footer (PLAN.md rule 13; P1 to P3).
    'Map data [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL), found through Nominatim. [Weather data by Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0). Travel times by [openrouteservice](https://openrouteservice.org/), or estimated.',
    '',
  ];

  return {
    day,
    markdown: lines.join('\n'),
    json: {
      generatedAt: input.generatedAt.toISOString(),
      model: input.model,
      orderSeed: ORDER_SEED,
      scenarios: { total, impossible },
      states,
      notCounted,
      days: collected.days,
      mapWaitMs: collected.mapWaitMs,
      travelEstimates: collected.travelEstimates,
      baselineModels: collected.baselineModels,
      unknownResults: collected.unknownResults,
      human: {
        ratings: human?.ratings
          ? { rated: human.ratings.ratings.length, onSheet: human.ratings.onSheet }
          : null,
        placeChecks: human?.placeChecks
          ? {
              checked: human.placeChecks.checks.length,
              unsure: human.placeChecks.unsure,
              onSheet: human.placeChecks.onSheet,
            }
          : null,
      },
      metrics,
    },
  };
}

/** Writes report-<day>.md and .json, replacing that day's earlier report. */
export function writeReport(dir: string, report: Report): { markdown: string; json: string } {
  mkdirSync(dir, { recursive: true });
  const markdown = path.join(dir, `report-${report.day}.md`);
  const json = path.join(dir, `report-${report.day}.json`);
  writeFileSync(markdown, report.markdown);
  writeFileSync(json, `${JSON.stringify(report.json, null, 2)}\n`);
  return { markdown, json };
}
