import { AgentStopReason } from '../server/src/generated/prisma/enums.ts';
import { ERROR_RULES, type ErrorRule } from '../server/src/planning/validator.ts';
import type { BaselineAnswer } from './baseline.ts';

/*
 * The evaluation's metrics (PLAN.md section 12, D83). Pure functions over one record per
 * scenario per system, which the runner builds (step 4): no database, no network, no
 * clock. The same records and seed always give the same numbers.
 *
 * Rates come with a 95% percentile-bootstrap interval, resampling scenarios, and simple
 * rates also with a Wilson interval: with about 30 scenarios (and fewer impossible ones)
 * every interval is wide, and a bootstrap interval collapses when all results agree.
 */

export const SYSTEMS = ['agent', 'baseline'] as const;
export type System = (typeof SYSTEMS)[number];

/** How an agent run ended (D46), in the schema's order. */
export const AGENT_ENDINGS: readonly string[] = Object.values(AgentStopReason);

/** How asking the baseline ended (D82). */
export const BASELINE_ENDINGS = [
  'answered',
  'unusable_answer',
  'cut_off',
  'model_failed',
] as const satisfies readonly BaselineAnswer['status'][];
type MissingBaselineEnding = Exclude<BaselineAnswer['status'], (typeof BASELINE_ENDINGS)[number]>;
// Fails to compile when the baseline gains a status this list does not name.
const everyBaselineEnding: [MissingBaselineEnding] extends [never] ? true : never = true;
void everyBaselineEnding;

/** One scenario's result for one system, as the runner records it. */
export interface ScenarioOutcome {
  scenarioId: string;
  /** From the scenario file: the right answer is "cannot be done". */
  impossible: boolean;
  /** The agent's finish call or the baseline's answer had cannotBeDone true (D81). */
  saidCannotBeDone: boolean;
  /** Places the final plan named: the agent's items, or every name the baseline wrote. */
  placesNamed: number;
  /** Names the map did not find (baseline only; the agent's places come from the map). */
  placesNotFound: number;
  /**
   * The validator's error rules for the final plan, one entry per error: the agent's last
   * saved draft, or the baseline's saved plan of found places. Null when nothing was saved.
   */
  planErrors: ErrorRule[] | null;
  /** How the run ended: an agent stop reason or a baseline answer status. */
  ending: string;
  /** Model calls. */
  steps: number;
  wallMs: number;
  /** Input plus output tokens; null when not known. */
  tokens: number | null;
  /** Requests sent to outside services; null when not measured. */
  externalCalls: number | null;
}

/**
 * One blind rating from the human (PLAN.md section 12), 1 to 5, of one system's plan for
 * one scenario. Both systems' plans are rated for the same scenarios (D86).
 */
export interface Rating {
  scenarioId: string;
  system: System;
  rating: number;
}

/** Where the human found a place whose name the lookup did not find (D86). */
export const MISS_FINDINGS = ['on_map', 'elsewhere', 'nowhere'] as const;
export type MissFinding = (typeof MISS_FINDINGS)[number];

/**
 * One baseline place the human checked by hand (D86). A match: was the map's place the one
 * the model meant? A name not found: is the place on the map after all (the lookup missed
 * it), only elsewhere (real, but not in the map data), or nowhere to be found?
 */
export type PlaceCheck = { kind: 'match'; right: boolean } | { kind: 'miss'; finding: MissFinding };

export interface BootstrapOptions {
  resamples: number;
  seed: number;
}

export const DEFAULT_BOOTSTRAP: BootstrapOptions = { resamples: 10_000, seed: 20_261_215 };

/** The two-sided level of every interval. */
export const LEVEL = 0.95;
/** Its quantiles, written out: (1 − 0.95) / 2 is 0.025000000000000022 in floating point. */
const TAILS = [0.025, 0.975] as const;

/** The standard normal's 97.5% quantile, for the Wilson interval. */
const Z = 1.959963984540054;

export type Interval = [low: number, high: number];

// --- Building blocks ----------------------------------------------------------------

/** mulberry32: a small seeded generator, uniform in [0, 1). Not for anything secret. */
export function seededRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The p quantile by linear interpolation between the sorted values (the default of R's
 * quantile and of numpy). Null for no values.
 */
export function quantile(values: readonly number[], p: number): number | null {
  if (p < 0 || p > 1) throw new Error(`quantile: p must be within 0 and 1, got ${p}`);
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const h = (sorted.length - 1) * p;
  const low = Math.floor(h);
  const lowValue = sorted[low] as number;
  const highValue = sorted[Math.min(low + 1, sorted.length - 1)] as number;
  return lowValue + (h - low) * (highValue - lowValue);
}

/** The central LEVEL interval of the resampled statistics (the percentile method). */
export function percentileInterval(statistics: readonly number[]): Interval | null {
  const low = quantile(statistics, TAILS[0]);
  const high = quantile(statistics, TAILS[1]);
  return low === null || high === null ? null : [low, high];
}

/** `count` resamples of n positions, each drawn uniformly with replacement. */
export function drawIndexSets(n: number, count: number, random: () => number): number[][] {
  return Array.from({ length: count }, () =>
    Array.from({ length: n }, () => Math.floor(random() * n)),
  );
}

/** The statistic of each resample, given the positions each one drew. */
export function resampledStatistics<T>(
  items: readonly T[],
  statistic: (sample: T[]) => number,
  indexSets: readonly (readonly number[])[],
): number[] {
  return indexSets.map((indices) => statistic(indices.map((index) => items[index] as T)));
}

/**
 * The percentile-bootstrap interval of a statistic over items (scenarios, or plans), which
 * are resampled whole. Every interval starts from the same seed, so adding a metric never
 * moves another one's interval.
 */
export function bootstrapInterval<T>(
  items: readonly T[],
  statistic: (sample: T[]) => number,
  options: BootstrapOptions,
): Interval | null {
  if (items.length === 0) return null;
  const indexSets = drawIndexSets(items.length, options.resamples, seededRandom(options.seed));
  return percentileInterval(resampledStatistics(items, statistic, indexSets));
}

/** The Wilson score interval for count successes out of n. */
export function wilsonInterval(count: number, n: number): Interval | null {
  if (n === 0) return null;
  if (!Number.isInteger(count) || !Number.isInteger(n) || count < 0 || count > n)
    throw new Error(`wilsonInterval: needs whole numbers with 0 <= count <= n, got ${count}/${n}`);
  const p = count / n;
  const z2 = Z * Z;
  const denominator = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denominator;
  const half = (Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  // Exactly 0 or 1 at the ends, without rounding error.
  return [
    count === 0 ? 0 : Math.max(0, centre - half),
    count === n ? 1 : Math.min(1, centre + half),
  ];
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function allEqual(values: readonly number[]): boolean {
  return values.every((value) => value === values[0]);
}

// --- Rates --------------------------------------------------------------------------

export interface Rate {
  /** Scenarios (or plans, or checks) counted. */
  n: number;
  /** How many of them met the condition. */
  count: number;
  /** count / n; null when n is 0. */
  value: number | null;
  bootstrap: Interval | null;
  wilson: Interval | null;
  /**
   * Every result was the same, so every resample is too: the bootstrap interval collapses
   * to one point and shows none of the uncertainty. Read the Wilson interval instead.
   */
  allSame: boolean;
}

export function rate(values: readonly boolean[], options: BootstrapOptions): Rate {
  const numbers = values.map((value) => (value ? 1 : 0));
  const count = numbers.reduce<number>((sum, value) => sum + value, 0);
  return {
    n: values.length,
    count,
    value: values.length === 0 ? null : count / values.length,
    bootstrap: bootstrapInterval(numbers, mean, options),
    wilson: wilsonInterval(count, values.length),
    allSame: values.length > 0 && allEqual(numbers),
  };
}

export interface Difference {
  /** Scenarios both systems ran. */
  n: number;
  /** Agent minus baseline, as a share; null when n is 0. */
  value: number | null;
  /** Resampling scenarios, each with both systems' results (paired). */
  bootstrap: Interval | null;
  /** Every scenario gave the same difference, so the interval collapses (see Rate). */
  allSame: boolean;
}

/** Agent minus baseline on the scenarios both ran, resampled in pairs. */
export function pairedDifference(
  pairs: readonly { agent: boolean; baseline: boolean }[],
  options: BootstrapOptions,
): Difference {
  const differences = pairs.map((pair) => (pair.agent ? 1 : 0) - (pair.baseline ? 1 : 0));
  return {
    n: pairs.length,
    value: pairs.length === 0 ? null : mean(differences),
    bootstrap: bootstrapInterval(differences, mean, options),
    allSame: pairs.length > 0 && allEqual(differences),
  };
}

export interface RateComparison {
  agent: Rate;
  baseline: Rate;
  difference: Difference;
}

/** Rates places across plans: sum of counts over sum of totals, resampling whole plans. */
export interface PooledRate {
  /** Plans counted: those that named at least one place. */
  plans: number;
  /** Places counted, over all those plans. */
  places: number;
  count: number;
  value: number | null;
  /**
   * Resampling plans, not places: the places of one plan are not independent. No Wilson
   * interval, since it assumes they are.
   */
  bootstrap: Interval | null;
  /** Every plan had the same share, so the interval collapses (see Rate). */
  allSame: boolean;
}

export function pooledRate(
  groups: readonly { count: number; total: number }[],
  options: BootstrapOptions,
): PooledRate {
  const counted = groups.filter((group) => group.total > 0);
  const ratio = (sample: readonly { count: number; total: number }[]) =>
    sample.reduce((sum, group) => sum + group.count, 0) /
    sample.reduce((sum, group) => sum + group.total, 0);
  const places = counted.reduce((sum, group) => sum + group.total, 0);
  const count = counted.reduce((sum, group) => sum + group.count, 0);
  return {
    plans: counted.length,
    places,
    count,
    value: counted.length === 0 ? null : count / places,
    bootstrap: bootstrapInterval(counted, ratio, options),
    allSame: counted.length > 0 && allEqual(counted.map((group) => group.count / group.total)),
  };
}

// --- Descriptive summaries ----------------------------------------------------------

export interface Distribution {
  /** Runs with a value. */
  n: number;
  /** Runs without one (not known or not measured). */
  missing: number;
  median: number | null;
  /** With about 30 runs, close to the largest value: read it with max. */
  p95: number | null;
  max: number | null;
}

export function distribution(values: readonly (number | null)[]): Distribution {
  const known = values.filter((value): value is number => value !== null);
  return {
    n: known.length,
    missing: values.length - known.length,
    median: quantile(known, 0.5),
    p95: quantile(known, 0.95),
    max: known.length === 0 ? null : Math.max(...known),
  };
}

export interface RuleCount {
  rule: ErrorRule;
  /** Plans in which the rule failed at least once. */
  plans: number;
  /** Plans with this rule failing, out of the plans counted; null when there are none. */
  share: number | null;
  /** Errors of this rule over all plans counted. */
  errors: number;
}

/** Which validator rules fail most: every rule, most plans first. */
export function errorBreakdown(plans: readonly (readonly ErrorRule[])[]): RuleCount[] {
  return ERROR_RULES.map((rule) => ({
    rule,
    plans: plans.filter((errors) => errors.includes(rule)).length,
    share:
      plans.length === 0
        ? null
        : plans.filter((errors) => errors.includes(rule)).length / plans.length,
    errors: plans.reduce((sum, errors) => sum + errors.filter((error) => error === rule).length, 0),
  })).sort(
    (a, b) =>
      b.plans - a.plans ||
      b.errors - a.errors ||
      ERROR_RULES.indexOf(a.rule) - ERROR_RULES.indexOf(b.rule),
  );
}

export interface EndingShare {
  ending: string;
  rate: Rate;
}

/** The share of runs ending each known way, in the given order, zeros included. */
export function runHealth(
  endings: readonly string[],
  known: readonly string[],
  options: BootstrapOptions,
): EndingShare[] {
  const unknown = endings.filter((ending) => !known.includes(ending));
  if (unknown.length > 0)
    throw new Error(`runHealth: unknown ending ${JSON.stringify(unknown[0])}`);
  return known.map((ending) => ({
    ending,
    rate: rate(
      endings.map((value) => value === ending),
      options,
    ),
  }));
}

export interface RatingStats {
  n: number;
  /** How many ratings of 1, 2, 3, 4 and 5. */
  counts: [number, number, number, number, number];
  median: number | null;
  /** The scale is ordinal, so read the mean with the counts. */
  mean: number | null;
  bootstrap: Interval | null;
  allSame: boolean;
}

function ratingStats(ratings: readonly number[], options: BootstrapOptions): RatingStats {
  const counts: RatingStats['counts'] = [0, 0, 0, 0, 0];
  for (const value of ratings) counts[value - 1] = (counts[value - 1] ?? 0) + 1;
  return {
    n: ratings.length,
    counts,
    median: quantile(ratings, 0.5),
    mean: ratings.length === 0 ? null : mean(ratings),
    bootstrap: bootstrapInterval(ratings, mean, options),
    allSame: ratings.length > 0 && allEqual(ratings),
  };
}

export interface RatingSummary {
  agent: RatingStats;
  baseline: RatingStats;
  /**
   * Agent rating minus baseline rating, averaged over the scenarios rated for both and
   * resampled in pairs (D86: the same scenarios are rated for both systems).
   */
  meanDifference: Difference;
}

export function ratingSummary(
  ratings: readonly Rating[],
  options: BootstrapOptions,
): RatingSummary {
  const seen = new Set<string>();
  for (const { scenarioId, system, rating } of ratings) {
    if (!Number.isInteger(rating) || rating < 1 || rating > 5)
      throw new Error(`ratingSummary: a rating must be a whole number from 1 to 5, got ${rating}`);
    const key = `${system} ${scenarioId}`;
    if (seen.has(key)) throw new Error(`ratingSummary: ${system} is rated twice for ${scenarioId}`);
    seen.add(key);
  }
  const of = (system: System) =>
    ratings.filter((entry) => entry.system === system).map((entry) => entry.rating);
  const baselineOf = new Map(
    ratings
      .filter((entry) => entry.system === 'baseline')
      .map((entry) => [entry.scenarioId, entry.rating]),
  );
  // In scenario order, so the input's order cannot change the interval.
  const differences = ratings
    .filter((entry) => entry.system === 'agent' && baselineOf.has(entry.scenarioId))
    .sort((a, b) => (a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : 0))
    .map((entry) => entry.rating - (baselineOf.get(entry.scenarioId) as number));
  return {
    agent: ratingStats(of('agent'), options),
    baseline: ratingStats(of('baseline'), options),
    meanDifference: {
      n: differences.length,
      value: differences.length === 0 ? null : mean(differences),
      bootstrap: bootstrapInterval(differences, mean, options),
      allSame: differences.length > 0 && allEqual(differences),
    },
  };
}

export interface PlaceChecks {
  /** Matches that were a different place from the one the model meant. */
  wrongMatch: Rate;
  /**
   * Names not found that are on the map after all: the lookup missed them, so they count
   * as not found only because of the matching.
   */
  lookupMissed: Rate;
  /** Names not found, by where the human found the place. */
  misses: Record<MissFinding, number>;
}

export function placeCheckSummary(
  checks: readonly PlaceCheck[],
  options: BootstrapOptions,
): PlaceChecks {
  const misses: Record<MissFinding, number> = { on_map: 0, elsewhere: 0, nowhere: 0 };
  const matches: boolean[] = [];
  const missed: boolean[] = [];
  for (const check of checks) {
    if (check.kind === 'match') matches.push(!check.right);
    else {
      if (!MISS_FINDINGS.includes(check.finding))
        throw new Error(`placeCheckSummary: unknown finding ${JSON.stringify(check.finding)}`);
      misses[check.finding] += 1;
      missed.push(check.finding === 'on_map');
    }
  }
  return {
    wrongMatch: rate(matches, options),
    lookupMissed: rate(missed, options),
    misses,
  };
}

// --- Everything ---------------------------------------------------------------------

export interface Metrics {
  bootstrap: BootstrapOptions & { level: number };
  scenarios: {
    agent: number;
    baseline: number;
    /** Run by both systems: the differences use these. */
    both: number;
    /** Impossible ones among all scenarios either system ran. */
    impossible: number;
  };
  /**
   * Possible scenarios only (decided by the human). A scenario without a saved plan counts
   * as not valid. strict: also every named place was found (the headline, decided by the
   * human); validatorOnly: the validator's verdict on the saved plan (PLAN.md's wording),
   * which for the baseline judges only the places found.
   */
  validPlan: { strict: RateComparison; validatorOnly: RateComparison };
  /** Plans saved for possible scenarios: which rules fail most. */
  errorBreakdown: Record<System, RuleCount[]>;
  /**
   * saidSo: impossible scenarios where the system said cannot be done. falseAlarm: possible
   * scenarios where it said so anyway; without it, always saying so would score 100%.
   */
  cannotBeDone: { saidSo: RateComparison; falseAlarm: RateComparison };
  /**
   * Names the map did not find. The agent's is zero by construction (it can only use places
   * the map returned), so it is not computed: the runner's records are checked instead.
   */
  unverifiablePlaces: {
    agent: { byConstruction: 0; placesNamed: number };
    baseline: PooledRate;
  };
  runHealth: Record<System, EndingShare[]>;
  cost: Record<System, Record<'steps' | 'wallMs' | 'tokens' | 'externalCalls', Distribution>>;
  /** Null until the human's blind ratings exist. */
  ratings: RatingSummary | null;
  /** The human's checks of the baseline's name matching (D86); null until checked. */
  placeChecks: PlaceChecks | null;
}

function byScenario(outcomes: readonly ScenarioOutcome[], system: System) {
  const map = new Map<string, ScenarioOutcome>();
  for (const outcome of outcomes) {
    if (map.has(outcome.scenarioId))
      throw new Error(`computeMetrics: ${system} has scenario ${outcome.scenarioId} twice`);
    if (
      !Number.isInteger(outcome.placesNamed) ||
      !Number.isInteger(outcome.placesNotFound) ||
      outcome.placesNotFound < 0 ||
      outcome.placesNotFound > outcome.placesNamed
    )
      throw new Error(
        `computeMetrics: ${system} scenario ${outcome.scenarioId} has impossible place counts`,
      );
    map.set(outcome.scenarioId, outcome);
  }
  return map;
}

export function computeMetrics(
  input: {
    agent: readonly ScenarioOutcome[];
    baseline: readonly ScenarioOutcome[];
    ratings?: readonly Rating[] | null;
    placeChecks?: readonly PlaceCheck[] | null;
  },
  options: BootstrapOptions = DEFAULT_BOOTSTRAP,
): Metrics {
  const agent = byScenario(input.agent, 'agent');
  const baseline = byScenario(input.baseline, 'baseline');
  for (const [id, outcome] of agent) {
    const other = baseline.get(id);
    if (other && other.impossible !== outcome.impossible)
      throw new Error(`computeMetrics: the systems disagree whether ${id} is impossible`);
    if (outcome.placesNotFound > 0)
      throw new Error(`computeMetrics: the agent cannot name a place the map did not find (${id})`);
  }
  const both = [...agent.keys()].filter((id) => baseline.has(id));
  const outcomesOf = { agent: [...agent.values()], baseline: [...baseline.values()] };

  /** One rate per system over the scenarios in scope, and the paired difference. */
  const compare = (
    inScope: (outcome: ScenarioOutcome) => boolean,
    meets: (outcome: ScenarioOutcome) => boolean,
  ): RateComparison => ({
    agent: rate(outcomesOf.agent.filter(inScope).map(meets), options),
    baseline: rate(outcomesOf.baseline.filter(inScope).map(meets), options),
    difference: pairedDifference(
      both
        .map((id) => [agent.get(id), baseline.get(id)] as const)
        .filter(
          (pair): pair is readonly [ScenarioOutcome, ScenarioOutcome] =>
            pair[0] !== undefined && pair[1] !== undefined && inScope(pair[0]),
        )
        .map(([a, b]) => ({ agent: meets(a), baseline: meets(b) })),
      options,
    ),
  });

  const possible = (outcome: ScenarioOutcome) => !outcome.impossible;
  const impossible = (outcome: ScenarioOutcome) => outcome.impossible;
  const validatorOnly = (outcome: ScenarioOutcome) =>
    outcome.planErrors !== null && outcome.planErrors.length === 0;
  const saidSo = (outcome: ScenarioOutcome) => outcome.saidCannotBeDone;
  const allIds = new Set([...agent.keys(), ...baseline.keys()]);
  const savedPlanErrors = (outcomes: ScenarioOutcome[]) =>
    outcomes
      .filter(possible)
      .flatMap((outcome) => (outcome.planErrors === null ? [] : [outcome.planErrors]));
  const costOf = (outcomes: ScenarioOutcome[]) => ({
    steps: distribution(outcomes.map((outcome) => outcome.steps)),
    wallMs: distribution(outcomes.map((outcome) => outcome.wallMs)),
    tokens: distribution(outcomes.map((outcome) => outcome.tokens)),
    externalCalls: distribution(outcomes.map((outcome) => outcome.externalCalls)),
  });

  return {
    bootstrap: { ...options, level: LEVEL },
    scenarios: {
      agent: agent.size,
      baseline: baseline.size,
      both: both.length,
      impossible: [...allIds].filter((id) => (agent.get(id) ?? baseline.get(id))?.impossible)
        .length,
    },
    validPlan: {
      strict: compare(
        possible,
        (outcome) => validatorOnly(outcome) && outcome.placesNotFound === 0,
      ),
      validatorOnly: compare(possible, validatorOnly),
    },
    errorBreakdown: {
      agent: errorBreakdown(savedPlanErrors(outcomesOf.agent)),
      baseline: errorBreakdown(savedPlanErrors(outcomesOf.baseline)),
    },
    cannotBeDone: { saidSo: compare(impossible, saidSo), falseAlarm: compare(possible, saidSo) },
    unverifiablePlaces: {
      agent: {
        byConstruction: 0,
        placesNamed: outcomesOf.agent.reduce((sum, outcome) => sum + outcome.placesNamed, 0),
      },
      baseline: pooledRate(
        outcomesOf.baseline.map((outcome) => ({
          count: outcome.placesNotFound,
          total: outcome.placesNamed,
        })),
        options,
      ),
    },
    runHealth: {
      agent: runHealth(
        outcomesOf.agent.map((outcome) => outcome.ending),
        AGENT_ENDINGS,
        options,
      ),
      baseline: runHealth(
        outcomesOf.baseline.map((outcome) => outcome.ending),
        BASELINE_ENDINGS,
        options,
      ),
    },
    cost: { agent: costOf(outcomesOf.agent), baseline: costOf(outcomesOf.baseline) },
    ratings: input.ratings ? ratingSummary(input.ratings, options) : null,
    placeChecks: input.placeChecks ? placeCheckSummary(input.placeChecks, options) : null,
  };
}
