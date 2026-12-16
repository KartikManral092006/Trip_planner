import { describe, expect, it } from 'vitest';
import {
  AGENT_ENDINGS,
  BASELINE_ENDINGS,
  bootstrapInterval,
  computeMetrics,
  DEFAULT_BOOTSTRAP,
  distribution,
  drawIndexSets,
  errorBreakdown,
  pairedDifference,
  percentileInterval,
  placeCheckSummary,
  pooledRate,
  quantile,
  rate,
  ratingSummary,
  resampledStatistics,
  runHealth,
  type ScenarioOutcome,
  seededRandom,
  wilsonInterval,
} from '../../../eval/metrics.ts';
import { ERROR_RULES } from '../../src/planning/validator.ts';

/*
 * Every expected number below was worked out by hand (PLAN.md section 14, Phase 7); the
 * working is in the comments. Bootstrap intervals are random by nature, so they are tested
 * through fixed resamples, cases whose answer is certain, and bounds.
 */

const OPTIONS = DEFAULT_BOOTSTRAP;
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

describe('quantile (linear interpolation)', () => {
  it('interpolates between the sorted values', () => {
    // Sorted 1, 2, 3, 4. Median: h = 3 × 0.5 = 1.5, so 2 + 0.5 × (3 − 2) = 2.5.
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(2.5);
    // p95: h = 3 × 0.95 = 2.85, so 3 + 0.85 × (4 − 3) = 3.85.
    expect(quantile([4, 1, 3, 2], 0.95)).toBeCloseTo(3.85, 12);
    // p25 of 10, 20, 30: h = 2 × 0.25 = 0.5, so 10 + 0.5 × 10 = 15.
    expect(quantile([10, 20, 30], 0.25)).toBe(15);
  });

  it('gives the ends at 0 and 1, the value itself for one value, and null for none', () => {
    expect(quantile([4, 1, 3, 2], 0)).toBe(1);
    expect(quantile([4, 1, 3, 2], 1)).toBe(4);
    expect(quantile([7], 0.95)).toBe(7);
    expect(quantile([], 0.5)).toBeNull();
  });

  it('does not reorder the values it was given', () => {
    const values = [3, 1, 2];
    quantile(values, 0.5);
    expect(values).toEqual([3, 1, 2]);
  });

  it('refuses a p outside 0 to 1', () => {
    expect(() => quantile([1], 1.5)).toThrow(/within 0 and 1/);
    expect(() => quantile([1], -0.1)).toThrow(/within 0 and 1/);
  });
});

describe('percentileInterval', () => {
  it('takes the 2.5% and 97.5% quantiles of the statistics', () => {
    // 0 to 40: h = 40 × 0.025 = 1 → 1, and h = 40 × 0.975 = 39 → 39.
    const statistics = Array.from({ length: 41 }, (_, index) => index);
    expect(percentileInterval(statistics)).toEqual([1, 39]);
    // 0 and 1: h = 0.025 → 0.025, and h = 0.975 → 0.975.
    expect(percentileInterval([1, 0])).toEqual([0.025, 0.975]);
    expect(percentileInterval([])).toBeNull();
  });
});

describe('resampling', () => {
  it('computes the statistic on the positions each resample drew', () => {
    // Means of [1,0,1,1], [0,0,0,0] and [1,1,1,1].
    expect(
      resampledStatistics([1, 0, 1, 1], mean, [
        [0, 1, 2, 3],
        [1, 1, 1, 1],
        [0, 0, 2, 3],
      ]),
    ).toEqual([0.75, 0, 1]);
  });

  it('turns each random number into a position: floor(r × n)', () => {
    const numbers = [0, 0.5, 0.99, 0.25];
    let next = 0;
    // 0 → 0, 0.5 × 4 = 2, 0.99 × 4 = 3.96 → 3, 0.25 × 4 = 1.
    expect(drawIndexSets(4, 1, () => numbers[next++] ?? 0)).toEqual([[0, 2, 3, 1]]);
  });

  it('draws with replacement: each of 2 items is drawn twice about a quarter of the time', () => {
    // With n = 2, both picks are item 0 with probability 1/4, item 1 with 1/4, mixed 1/2.
    const sets = drawIndexSets(2, 10_000, seededRandom(OPTIONS.seed));
    const share = (sum: number) =>
      sets.filter((set) => set.reduce((total, index) => total + index, 0) === sum).length /
      sets.length;
    expect(share(0)).toBeCloseTo(0.25, 1);
    expect(share(1)).toBeCloseTo(0.5, 1);
    expect(share(2)).toBeCloseTo(0.25, 1);
  });
});

describe('seededRandom', () => {
  it('repeats the same numbers for the same seed, and different ones for another seed', () => {
    const first = seededRandom(42);
    const second = seededRandom(42);
    const other = seededRandom(43);
    const a = Array.from({ length: 5 }, first);
    expect(Array.from({ length: 5 }, second)).toEqual(a);
    expect(Array.from({ length: 5 }, other)).not.toEqual(a);
  });

  it('stays in [0, 1) and spreads evenly over ten bins', () => {
    const random = seededRandom(OPTIONS.seed);
    const bins = Array.from({ length: 10 }, () => 0);
    const draws = 100_000;
    let lowest = 1;
    let highest = 0;
    for (let i = 0; i < draws; i++) {
      const value = random();
      lowest = Math.min(lowest, value);
      highest = Math.max(highest, value);
      bins[Math.floor(value * 10)]! += 1;
    }
    expect(lowest).toBeGreaterThanOrEqual(0);
    expect(highest).toBeLessThan(1);
    // Each bin expects 10,000; its standard deviation is about 95, so ±500 is over 5.
    for (const count of bins) expect(Math.abs(count - draws / 10)).toBeLessThan(500);
  });
});

describe('bootstrapInterval', () => {
  it('collapses to one point when every item is the same', () => {
    expect(bootstrapInterval([1, 1, 1], mean, OPTIONS)).toEqual([1, 1]);
  });

  it('spans 0 to 1 for the mean of one 0 and one 1', () => {
    // Resample means: 0 (1/4), 0.5 (1/2), 1 (1/4). About 2,500 of the 10,000 are 0, so the
    // 2.5% quantile is 0; about 2,500 are 1, so the 97.5% quantile is 1.
    expect(bootstrapInterval([0, 1], mean, OPTIONS)).toEqual([0, 1]);
  });

  it('gives the same interval for the same seed, and null for no items', () => {
    const items = [0, 1, 1, 0, 1, 1, 1];
    expect(bootstrapInterval(items, mean, OPTIONS)).toEqual(
      bootstrapInterval(items, mean, OPTIONS),
    );
    expect(bootstrapInterval([], mean, OPTIONS)).toBeNull();
  });
});

describe('wilsonInterval', () => {
  // p̂ = k/n, z = 1.96: centre (p̂ + z²/2n) / (1 + z²/n), half-width
  // z √(p̂(1 − p̂)/n + z²/4n²) / (1 + z²/n).
  it('matches the hand-worked values', () => {
    // 3/10: centre 0.49207/1.38415 = 0.35550, half 0.34287/1.38415 = 0.24771.
    const [low, high] = wilsonInterval(3, 10)!;
    expect(low).toBeCloseTo(0.1078, 4);
    expect(high).toBeCloseTo(0.6032, 4);
  });

  it('is exactly 1 (or 0) at the end it touches, and still wide on the other side', () => {
    // 5/5: centre 1.38415/1.76829 = 0.78276, half 0.38415/1.76829 = 0.21724.
    const [low, high] = wilsonInterval(5, 5)!;
    expect(low).toBeCloseTo(0.5655, 4);
    expect(high).toBe(1);
    const [zeroLow, zeroHigh] = wilsonInterval(0, 5)!;
    expect(zeroLow).toBe(0);
    expect(zeroHigh).toBeCloseTo(0.4345, 4);
  });

  it('gives null for no results and refuses impossible counts', () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(() => wilsonInterval(6, 5)).toThrow(/0 <= count <= n/);
    expect(() => wilsonInterval(1.5, 5)).toThrow(/whole numbers/);
  });
});

describe('rate', () => {
  it('counts the share that meets the condition, with both intervals', () => {
    const result = rate([true, false, true, true], OPTIONS);
    expect(result).toMatchObject({ n: 4, count: 3, value: 0.75, allSame: false });
    expect(result.wilson).toEqual(wilsonInterval(3, 4));
    const [low, high] = result.bootstrap!;
    // Every resample mean is a quarter between 0 and 1.
    expect(low).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThanOrEqual(1);
    expect(low).toBeLessThan(0.75);
    expect(high).toBeGreaterThanOrEqual(0.75);
  });

  it('marks a rate where every result agrees: the bootstrap collapses, Wilson does not', () => {
    // 3/3: Wilson's centre 1.64024/2.28049 = 0.71925, half 0.64024/2.28049 = 0.28075.
    const result = rate([true, true, true], OPTIONS);
    expect(result).toMatchObject({ value: 1, bootstrap: [1, 1], allSame: true });
    expect(result.wilson![0]).toBeCloseTo(0.4385, 4);
  });

  it('has no value or interval for no results', () => {
    expect(rate([], OPTIONS)).toEqual({
      n: 0,
      count: 0,
      value: null,
      bootstrap: null,
      wilson: null,
      allSame: false,
    });
  });
});

describe('pairedDifference', () => {
  it('is the mean of per-scenario differences, agent minus baseline', () => {
    // Differences 1, 0, 0, 1 → 0.5.
    const result = pairedDifference(
      [
        { agent: true, baseline: false },
        { agent: true, baseline: true },
        { agent: false, baseline: false },
        { agent: true, baseline: false },
      ],
      OPTIONS,
    );
    expect(result).toMatchObject({ n: 4, value: 0.5, allSame: false });
    const [low, high] = result.bootstrap!;
    expect(low).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThanOrEqual(1);
  });

  it('resamples scenarios in pairs: systems that agree everywhere differ by exactly 0', () => {
    // Each system alone is 1/2 with a wide interval; resampled unpaired, the difference
    // would range widely too. Paired, every difference is 0.
    const result = pairedDifference(
      [
        { agent: true, baseline: true },
        { agent: false, baseline: false },
        { agent: true, baseline: true },
        { agent: false, baseline: false },
      ],
      OPTIONS,
    );
    expect(result).toEqual({ n: 4, value: 0, bootstrap: [0, 0], allSame: true });
  });

  it('has no value for no shared scenarios', () => {
    expect(pairedDifference([], OPTIONS)).toEqual({
      n: 0,
      value: null,
      bootstrap: null,
      allSame: false,
    });
  });
});

describe('pooledRate', () => {
  it('pools places across plans and leaves out plans that named none', () => {
    // (1 + 0 + 3) / (4 + 2 + 3) = 4/9. The mean of per-plan shares would be
    // (0.25 + 0 + 1) / 3 = 0.4167, a different number.
    const result = pooledRate(
      [
        { count: 1, total: 4 },
        { count: 0, total: 2 },
        { count: 3, total: 3 },
        { count: 0, total: 0 },
      ],
      OPTIONS,
    );
    expect(result).toMatchObject({ plans: 3, places: 9, count: 4, allSame: false });
    expect(result.value).toBeCloseTo(4 / 9, 12);
  });

  it('resamples whole plans, not single places', () => {
    // Plan A: 10 of 10 not found; plan B: 0 of 10. Resampling plans gives 1 (A twice, 1/4),
    // 0.5 (1/2) or 0 (B twice, 1/4), so the interval is [0, 1]. Resampling the 20 places
    // one by one would give shares near 0.5, roughly [0.3, 0.7].
    expect(
      pooledRate(
        [
          { count: 10, total: 10 },
          { count: 0, total: 10 },
        ],
        OPTIONS,
      ).bootstrap,
    ).toEqual([0, 1]);
  });

  it('marks plans that all share the same rate, and gives null for none', () => {
    expect(
      pooledRate(
        [
          { count: 0, total: 3 },
          { count: 0, total: 5 },
        ],
        OPTIONS,
      ),
    ).toMatchObject({ value: 0, bootstrap: [0, 0], allSame: true });
    expect(pooledRate([{ count: 0, total: 0 }], OPTIONS)).toEqual({
      plans: 0,
      places: 0,
      count: 0,
      value: null,
      bootstrap: null,
      allSame: false,
    });
  });
});

describe('distribution', () => {
  it('gives median, p95 and max of the known values and counts the missing ones', () => {
    // Known values sorted: 1, 2, 3, 10. Median: h = 1.5 → 2.5. p95: h = 2.85 →
    // 3 + 0.85 × 7 = 8.95.
    const result = distribution([3, null, 1, 2, 10]);
    expect(result).toMatchObject({ n: 4, missing: 1, median: 2.5, max: 10 });
    expect(result.p95).toBeCloseTo(8.95, 12);
  });

  it('has no values when nothing was measured', () => {
    expect(distribution([null, null])).toEqual({
      n: 0,
      missing: 2,
      median: null,
      p95: null,
      max: null,
    });
  });
});

describe('errorBreakdown', () => {
  it('counts plans and errors per rule: most plans first, then most errors, then rule order', () => {
    const result = errorBreakdown([
      ['time_overlap', 'over_budget'],
      ['over_budget'],
      [],
      ['duplicate_place', 'duplicate_place'],
    ]);
    expect(result.slice(0, 3)).toEqual([
      { rule: 'over_budget', plans: 2, share: 0.5, errors: 2 },
      // One plan each: duplicate_place has more errors, so it comes first, although the
      // validator lists time_overlap before it.
      { rule: 'duplicate_place', plans: 1, share: 0.25, errors: 2 },
      { rule: 'time_overlap', plans: 1, share: 0.25, errors: 1 },
    ]);
    // The rules that never failed follow, in the validator's order.
    expect(result.slice(3).map((entry) => entry.rule)).toEqual([
      'place_too_far',
      'ends_before_start',
      'day_outside_trip',
      'not_enough_travel_time',
      'day_too_long',
    ]);
    expect(result.slice(3).every((entry) => entry.plans === 0 && entry.share === 0)).toBe(true);
  });

  it('lists every rule with no share when there are no plans', () => {
    const result = errorBreakdown([]);
    expect(result.map((entry) => entry.rule)).toEqual([...ERROR_RULES]);
    expect(result.every((entry) => entry.share === null && entry.errors === 0)).toBe(true);
  });
});

describe('runHealth', () => {
  it('gives every known ending, in order, zeros included', () => {
    const result = runHealth(['finished', 'finished', 'step_limit'], AGENT_ENDINGS, OPTIONS);
    expect(result.map((entry) => entry.ending)).toEqual([...AGENT_ENDINGS]);
    const share = (ending: string) => result.find((entry) => entry.ending === ending)!.rate;
    expect(share('finished')).toMatchObject({ n: 3, count: 2 });
    expect(share('step_limit')).toMatchObject({ n: 3, count: 1 });
    expect(share('llm_error')).toMatchObject({ n: 3, count: 0, allSame: true });
  });

  it("refuses an ending it does not know, so a runner's mistake is not hidden", () => {
    expect(() => runHealth(['finished', 'crashed'], AGENT_ENDINGS, OPTIONS)).toThrow(
      /unknown ending "crashed"/,
    );
  });

  it("knows the agent's stop reasons and the baseline's answer statuses", () => {
    expect(AGENT_ENDINGS).toEqual(
      expect.arrayContaining(['finished', 'replied', 'step_limit', 'llm_error']),
    );
    expect([...BASELINE_ENDINGS]).toEqual([
      'answered',
      'unusable_answer',
      'cut_off',
      'model_failed',
    ]);
  });
});

describe('ratingSummary', () => {
  const rated = (scenarioId: string, system: 'agent' | 'baseline', rating: number) => ({
    scenarioId,
    system,
    rating,
  });
  // a and b are rated for both systems; c only for the agent.
  const ratings = [
    rated('a', 'agent', 5),
    rated('b', 'agent', 2),
    rated('c', 'agent', 4),
    rated('a', 'baseline', 4),
    rated('b', 'baseline', 1),
  ];

  it('counts each score and gives the median and mean per system', () => {
    const result = ratingSummary(ratings, OPTIONS);
    // Agent 5, 2, 4: mean 11/3, median 4. Baseline 4, 1: mean 2.5, median 2.5.
    expect(result.agent).toMatchObject({ n: 3, counts: [0, 1, 0, 1, 1], median: 4 });
    expect(result.agent.mean).toBeCloseTo(11 / 3, 12);
    expect(result.baseline).toMatchObject({ n: 2, counts: [1, 0, 0, 1, 0], median: 2.5 });
  });

  it('pairs the difference by scenario, leaving out scenarios rated for one system only', () => {
    // a: 5 − 4 = 1; b: 2 − 1 = 1; c has no baseline rating, so its 4 is left out.
    const { meanDifference } = ratingSummary(ratings, OPTIONS);
    expect(meanDifference).toMatchObject({ n: 2, value: 1, allSame: true });
    // Pairs are resampled whole, so every resample's mean is 1. Resampling each system on
    // its own would mix a's agent rating with b's baseline rating (5 − 1 = 4, 2 − 4 = −2),
    // and the interval could not be a single point.
    expect(meanDifference.bootstrap).toEqual([1, 1]);
  });

  it('gives the same interval whatever order the ratings come in', () => {
    // Differences 4, −3, 0, 2, 1, −1 for scenarios p to u.
    const pairs: [string, number, number][] = [
      ['p', 5, 1],
      ['q', 1, 4],
      ['r', 3, 3],
      ['s', 4, 2],
      ['t', 2, 1],
      ['u', 2, 3],
    ];
    const inOrder = pairs.flatMap(([id, agent, baseline]) => [
      rated(id, 'agent', agent),
      rated(id, 'baseline', baseline),
    ]);
    const reversed = [...inOrder].reverse();
    expect(ratingSummary(reversed, OPTIONS).meanDifference).toEqual(
      ratingSummary(inOrder, OPTIONS).meanDifference,
    );
  });

  it('has no difference until a scenario is rated for both systems', () => {
    expect(ratingSummary(ratings.slice(0, 3), OPTIONS).meanDifference).toEqual({
      n: 0,
      value: null,
      bootstrap: null,
      allSame: false,
    });
  });

  it('refuses a rating outside 1 to 5 or not whole, and a plan rated twice', () => {
    for (const rating of [0, 6, 3.5])
      expect(() => ratingSummary([rated('a', 'agent', rating)], OPTIONS)).toThrow(
        /whole number from 1 to 5/,
      );
    expect(() => ratingSummary([rated('a', 'agent', 4), rated('a', 'agent', 5)], OPTIONS)).toThrow(
      /agent is rated twice for a/,
    );
  });
});

describe('placeCheckSummary', () => {
  it('gives the share of wrong matches and of names the lookup missed', () => {
    const result = placeCheckSummary(
      [
        { kind: 'match', right: true },
        { kind: 'match', right: false },
        { kind: 'match', right: true },
        { kind: 'match', right: true },
        { kind: 'miss', finding: 'on_map' },
        { kind: 'miss', finding: 'elsewhere' },
        { kind: 'miss', finding: 'nowhere' },
        { kind: 'miss', finding: 'nowhere' },
        { kind: 'miss', finding: 'nowhere' },
      ],
      OPTIONS,
    );
    // 1 of 4 matches wrong; Wilson for 1/4 is about [0.0456, 0.6994].
    expect(result.wrongMatch).toMatchObject({ n: 4, count: 1, value: 0.25 });
    expect(result.wrongMatch.wilson![1]).toBeCloseTo(0.6994, 4);
    // 1 of 5 names not found is on the map after all.
    expect(result.lookupMissed).toMatchObject({ n: 5, count: 1, value: 0.2 });
    expect(result.misses).toEqual({ on_map: 1, elsewhere: 1, nowhere: 3 });
  });

  it('refuses a finding it does not know', () => {
    expect(() =>
      placeCheckSummary([{ kind: 'miss', finding: 'maybe' as 'nowhere' }], OPTIONS),
    ).toThrow(/unknown finding "maybe"/);
  });
});

describe('computeMetrics', () => {
  function outcome(fields: Partial<ScenarioOutcome> & { scenarioId: string }): ScenarioOutcome {
    return {
      impossible: false,
      saidCannotBeDone: false,
      placesNamed: 0,
      placesNotFound: 0,
      planErrors: null,
      ending: 'finished',
      steps: 1,
      wallMs: 1000,
      tokens: 100,
      externalCalls: null,
      ...fields,
    };
  }

  /*
   * s1–s4 were run by both systems, s5 by the agent only and s6 by the baseline only.
   * s4 and s5 are impossible.
   *
   *        agent                                baseline
   * s1     valid, 5 places                      valid on found places, 1 of 6 not found
   * s2     time_overlap                         over_budget + time_overlap, 5 places
   * s3     no plan, llm_error                   valid, 3 places
   * s4     said so, over_budget draft (4)       did not say so, over_budget, 2 of 4 not found
   * s5     said so, no plan                     —
   * s6     —                                    said so (a false alarm), no plan
   */
  const agent = [
    outcome({ scenarioId: 's1', planErrors: [], placesNamed: 5, steps: 10, tokens: 5000 }),
    outcome({ scenarioId: 's2', planErrors: ['time_overlap'], placesNamed: 4, steps: 14 }),
    outcome({ scenarioId: 's3', ending: 'llm_error', steps: 3, tokens: null }),
    outcome({
      scenarioId: 's4',
      impossible: true,
      saidCannotBeDone: true,
      planErrors: ['over_budget'],
      placesNamed: 4,
      steps: 8,
    }),
    outcome({ scenarioId: 's5', impossible: true, saidCannotBeDone: true, steps: 6 }),
  ];
  const baseline = [
    outcome({
      scenarioId: 's1',
      ending: 'answered',
      planErrors: [],
      placesNamed: 6,
      placesNotFound: 1,
    }),
    outcome({
      scenarioId: 's2',
      ending: 'answered',
      planErrors: ['over_budget', 'time_overlap'],
      placesNamed: 5,
    }),
    outcome({ scenarioId: 's3', ending: 'answered', planErrors: [], placesNamed: 3 }),
    outcome({
      scenarioId: 's4',
      ending: 'answered',
      impossible: true,
      planErrors: ['over_budget'],
      placesNamed: 4,
      placesNotFound: 2,
    }),
    outcome({ scenarioId: 's6', ending: 'answered', saidCannotBeDone: true }),
  ];
  const metrics = computeMetrics({ agent, baseline });

  it('counts the scenarios each system ran, those both ran, and the impossible ones', () => {
    expect(metrics.scenarios).toEqual({ agent: 5, baseline: 5, both: 4, impossible: 2 });
    expect(metrics.bootstrap).toEqual({ resamples: 10_000, seed: 20_261_215, level: 0.95 });
  });

  it('counts valid plans on possible scenarios only, strictly and as the validator saw them', () => {
    const { strict, validatorOnly } = metrics.validPlan;
    // Agent, s1–s3: valid, not, no plan → 1/3 both ways.
    expect(strict.agent).toMatchObject({ n: 3, count: 1 });
    expect(validatorOnly.agent).toMatchObject({ n: 3, count: 1 });
    // Baseline, s1, s2, s3, s6. Strict: s1 has a place not found, s2 has errors, s3 is
    // valid, s6 has no plan → 1/4. Validator only: s1 and s3 → 2/4.
    expect(strict.baseline).toMatchObject({ n: 4, count: 1, value: 0.25 });
    expect(validatorOnly.baseline).toMatchObject({ n: 4, count: 2, value: 0.5 });
    // Paired on s1–s3. Strict: (1−0) + (0−0) + (0−1) = 0. Validator only:
    // (1−1) + (0−0) + (0−1) = −1, over 3.
    expect(strict.difference).toMatchObject({ n: 3, value: 0, allSame: false });
    // The pairs matter, not only the means: differences 1, 0, −1. A resample is all −1
    // (or all 1) with probability 1/27 ≈ 3.7%, above 2.5%, so the interval is [−1, 1].
    // Pairing s1 with s3's baseline instead would give differences 0, 0, 0 and [0, 0].
    expect(strict.difference.bootstrap).toEqual([-1, 1]);
    expect(validatorOnly.difference.n).toBe(3);
    expect(validatorOnly.difference.value).toBeCloseTo(-1 / 3, 12);
  });

  it('breaks down the errors of plans saved for possible scenarios', () => {
    // Agent: s1 and s2 (s3 saved nothing; s4 is impossible, so its over_budget is left out).
    expect(metrics.errorBreakdown.agent[0]).toEqual({
      rule: 'time_overlap',
      plans: 1,
      share: 0.5,
      errors: 1,
    });
    expect(metrics.errorBreakdown.agent.find((entry) => entry.rule === 'over_budget')?.plans).toBe(
      0,
    );
    // Baseline: s1, s2 and s3. A tie at one plan each, so the validator's order decides.
    expect(metrics.errorBreakdown.baseline.slice(0, 2)).toEqual([
      { rule: 'time_overlap', plans: 1, share: 1 / 3, errors: 1 },
      { rule: 'over_budget', plans: 1, share: 1 / 3, errors: 1 },
    ]);
  });

  it('counts saying "cannot be done", on impossible scenarios and as false alarms', () => {
    const { saidSo, falseAlarm } = metrics.cannotBeDone;
    // Impossible. Agent: s4 and s5 → 2/2, every result the same. Baseline: s4 → 0/1.
    expect(saidSo.agent).toMatchObject({ n: 2, count: 2, bootstrap: [1, 1], allSame: true });
    expect(saidSo.agent.wilson).toEqual(wilsonInterval(2, 2));
    expect(saidSo.baseline).toMatchObject({ n: 1, count: 0 });
    // Paired on s4 only: 1 − 0.
    expect(saidSo.difference).toMatchObject({ n: 1, value: 1 });
    // Possible. Agent: none of s1–s3 → 0/3. Baseline: s6 of s1, s2, s3, s6 → 1/4.
    expect(falseAlarm.agent).toMatchObject({ n: 3, count: 0 });
    expect(falseAlarm.baseline).toMatchObject({ n: 4, count: 1 });
    // Paired on s1–s3: no false alarm on either side.
    expect(falseAlarm.difference).toMatchObject({ n: 3, value: 0, allSame: true });
  });

  it("pools the baseline's places not found and states the agent's as zero", () => {
    // Agent: 5 + 4 + 0 + 4 + 0 = 13 places named.
    expect(metrics.unverifiablePlaces.agent).toEqual({ byConstruction: 0, placesNamed: 13 });
    // Baseline: (1 + 0 + 0 + 2) / (6 + 5 + 3 + 4) = 3/18 over 4 plans; s6 named none.
    const { baseline: places } = metrics.unverifiablePlaces;
    expect(places).toMatchObject({ plans: 4, places: 18, count: 3 });
    expect(places.value).toBeCloseTo(1 / 6, 12);
  });

  it('gives run health per system', () => {
    const count = (system: 'agent' | 'baseline', ending: string) =>
      metrics.runHealth[system].find((entry) => entry.ending === ending)?.rate.count;
    expect(count('agent', 'finished')).toBe(4);
    expect(count('agent', 'llm_error')).toBe(1);
    expect(count('agent', 'step_limit')).toBe(0);
    expect(count('baseline', 'answered')).toBe(5);
  });

  it('gives cost and speed per system', () => {
    // Agent steps sorted 3, 6, 8, 10, 14: median 8; p95 h = 3.8 → 10 + 0.8 × 4 = 13.2.
    expect(metrics.cost.agent.steps).toMatchObject({ n: 5, median: 8, max: 14 });
    expect(metrics.cost.agent.steps.p95).toBeCloseTo(13.2, 12);
    // s3's tokens are not known.
    expect(metrics.cost.agent.tokens).toMatchObject({ n: 4, missing: 1, max: 5000 });
    expect(metrics.cost.baseline.externalCalls).toMatchObject({ n: 0, missing: 5 });
  });

  it('leaves the ratings and the place checks empty until the human provides them', () => {
    expect(metrics.ratings).toBeNull();
    expect(metrics.placeChecks).toBeNull();
  });

  it("includes the human's ratings and place checks when given", () => {
    const withHuman = computeMetrics({
      agent,
      baseline,
      placeChecks: [
        { kind: 'match', right: false },
        { kind: 'miss', finding: 'on_map' },
      ],
      ratings: [{ scenarioId: 's1', system: 'agent', rating: 4 }],
    });
    expect(withHuman.placeChecks?.wrongMatch).toMatchObject({ n: 1, count: 1 });
    expect(withHuman.placeChecks?.lookupMissed).toMatchObject({ n: 1, count: 1 });
    expect(withHuman.ratings?.agent.n).toBe(1);
  });

  it('refuses records that cannot be right', () => {
    const run = (a: ScenarioOutcome[], b: ScenarioOutcome[]) => () =>
      computeMetrics({ agent: a, baseline: b });
    expect(run([outcome({ scenarioId: 's1' }), outcome({ scenarioId: 's1' })], [])).toThrow(
      /agent has scenario s1 twice/,
    );
    expect(
      run([outcome({ scenarioId: 's1' })], [outcome({ scenarioId: 's1', impossible: true })]),
    ).toThrow(/disagree whether s1 is impossible/);
    expect(run([outcome({ scenarioId: 's1', placesNamed: 2, placesNotFound: 1 })], [])).toThrow(
      /agent cannot name a place the map did not find/,
    );
    expect(run([], [outcome({ scenarioId: 's1', placesNamed: 1, placesNotFound: 2 })])).toThrow(
      /impossible place counts/,
    );
    expect(run([outcome({ scenarioId: 's1', ending: 'answered' })], [])).toThrow(
      /unknown ending "answered"/,
    );
  });
});
