import { describe, expect, it } from 'vitest';
import { distanceKm } from '../../src/domain/geo.ts';
import type { Pace } from '../../src/generated/prisma/enums.ts';
import { parseClockTime } from '../../src/planning/clock.ts';
import { VALIDATION_SETTINGS, type ValidationSettings } from '../../src/planning/settings.ts';
import {
  dateOfDay,
  datesNeedingForecast,
  validatePlan,
  type ForecastFact,
  type ValidationFacts,
  type ValidatorItem,
  type ValidatorLeg,
} from '../../src/planning/validator.ts';

/*
 * Table-driven tests for every validator rule (PLAN.md section 8), with boundary cases.
 * Coordinates, times and amounts here are made-up test inputs, not data about any place.
 */

const DEST = { lat: 10, lon: 20 };
const TRIP = { startDate: '2027-04-02', endDate: '2027-04-04', destination: DEST, currency: 'INR' };

interface Spec {
  day?: number;
  at: string;
  until: string;
  place?: string;
  outdoor?: boolean;
  cost?: string | null;
  lat?: number;
}

/**
 * Builds items from specs (position = order within its day) and a leg between each pair
 * of consecutive items of a day. `travel` is the leg duration in seconds, by the index of
 * the item the leg arrives at; default 0.
 */
function build(specs: Spec[], travel: Record<number, number> = {}, estimated: number[] = []) {
  const positions = new Map<number, number>();
  const items: ValidatorItem[] = specs.map((spec, index) => {
    const dayNo = spec.day ?? 1;
    const position = (positions.get(dayNo) ?? 0) + 1;
    positions.set(dayNo, position);
    return {
      id: `i${index}`,
      dayNo,
      position,
      placeId: spec.place ?? `p${index}`,
      lat: spec.lat ?? DEST.lat,
      lon: DEST.lon,
      startMin: parseClockTime(spec.at),
      endMin: parseClockTime(spec.until),
      outdoor: spec.outdoor ?? false,
      costPerPerson: spec.cost === undefined ? '0' : spec.cost,
    };
  });
  const legs: ValidatorLeg[] = items.flatMap((to, index) => {
    const from = items[index - 1];
    if (!from || from.dayNo !== to.dayNo) return [];
    return [
      {
        fromItemId: from.id,
        toItemId: to.id,
        profile: 'walking' as const,
        durationS: travel[index] ?? 0,
        distanceM: 0,
        estimated: estimated.includes(index),
      },
    ];
  });
  return { items, legs };
}

type Member = ValidationFacts['members'][number];
const member = (pace: Pace = 'packed', budget: string | null = '1000000'): Member => ({
  userId: `u-${pace}-${budget ?? 'none'}`,
  budgetPerPerson: budget,
  pace,
});

function validate(
  specs: Spec[],
  options: {
    travel?: Record<number, number>;
    estimated?: number[];
    members?: Member[];
    categoryBudgets?: ValidationFacts['categoryBudgets'];
    forecasts?: Record<string, ForecastFact>;
    settings?: Partial<ValidationSettings>;
  } = {},
) {
  const { items, legs } = build(specs, options.travel, options.estimated);
  return validatePlan(
    items,
    {
      trip: TRIP,
      members: options.members ?? [member()],
      categoryBudgets: options.categoryBudgets ?? {},
      legs,
      forecasts: options.forecasts ?? {},
    },
    { ...VALIDATION_SETTINGS, ...options.settings },
  );
}

const rules = (issues: { rule: string }[]) => issues.map((issue) => issue.rule);
const errorRules = (...args: Parameters<typeof validate>) => rules(validate(...args).errors);

it('a sensible plan has no errors', () => {
  const report = validate(
    [
      { at: '09:00', until: '11:00' },
      { at: '11:30', until: '13:00' },
      { day: 2, at: '10:00', until: '12:00' },
    ],
    { travel: { 1: 15 * 60 } },
  );
  expect(report.errors).toEqual([]);
});

describe('rule 1: place too far from the destination', () => {
  const place = { lat: DEST.lat + 0.5 };
  const km = distanceKm(DEST, { lat: place.lat, lon: DEST.lon });

  it.each([
    { name: 'well inside the limit', maxDistanceKm: km + 10, error: false },
    { name: 'exactly at the limit', maxDistanceKm: km, error: false },
    { name: 'just over the limit', maxDistanceKm: km - 0.001, error: true },
  ])('$name', ({ maxDistanceKm, error }) => {
    const report = validate([{ at: '09:00', until: '10:00', ...place }], {
      settings: { maxDistanceKm },
    });
    expect(rules(report.errors).includes('place_too_far')).toBe(error);
  });

  it('uses 60 km by default and reports the distance', () => {
    const far = { lat: DEST.lat + 1 }; // about 111 km north
    const report = validate([{ at: '09:00', until: '10:00', ...far }]);
    expect(report.errors[0]).toMatchObject({
      rule: 'place_too_far',
      itemIds: ['i0'],
      details: { maxKm: 60 },
    });
    expect(report.errors[0]?.message).toMatch(/^day 1, item 1 is 111\.\d km/);
  });
});

describe('rule 2: an item must end after it starts', () => {
  it.each([
    { at: '09:00', until: '10:00', error: false },
    { at: '10:00', until: '10:00', error: true }, // zero length (D41)
    { at: '10:00', until: '09:00', error: true },
    { at: '00:00', until: '23:59', error: false },
  ])('$at to $until', ({ at, until, error }) => {
    const found = errorRules([{ at, until }], { members: [] }).includes('ends_before_start');
    expect(found).toBe(error);
  });
});

describe('rule 2: items on one day must not overlap', () => {
  it.each([
    { name: 'touching (10:00 end, 10:00 start)', b: { at: '10:00', until: '11:00' }, error: false },
    { name: 'one minute of overlap', b: { at: '09:59', until: '11:00' }, error: true },
    { name: 'one inside the other', b: { at: '09:15', until: '09:45' }, error: true },
    { name: 'same time on another day', b: { day: 2, at: '09:00', until: '10:00' }, error: false },
  ])('$name', ({ b, error }) => {
    const found = errorRules([{ at: '09:00', until: '10:00' }, b]).includes('time_overlap');
    expect(found).toBe(error);
  });

  it('reports each overlapping pair once, also when not consecutive', () => {
    const report = validate([
      { at: '09:00', until: '12:00' },
      { at: '12:30', until: '13:00' },
      { at: '11:00', until: '11:30' },
    ]);
    const overlaps = report.errors.filter((issue) => issue.rule === 'time_overlap');
    expect(overlaps.map((issue) => issue.itemIds)).toEqual([['i0', 'i2']]);
  });
});

describe('rule 3: day outside the trip (3 days)', () => {
  it.each([
    { day: 0, error: true },
    { day: 1, error: false },
    { day: 3, error: false },
    { day: 4, error: true },
  ])('day $day', ({ day, error }) => {
    expect(errorRules([{ day, at: '09:00', until: '10:00' }]).includes('day_outside_trip')).toBe(
      error,
    );
  });
});

describe('rule 4: enough time to travel between consecutive items', () => {
  // A 15-minute leg plus the 10-minute buffer needs a 25-minute gap.
  it.each([
    { name: 'gap = travel + buffer', next: '10:25', error: false },
    { name: 'one minute short', next: '10:24', error: true },
    { name: 'no gap at all', next: '10:00', error: true },
  ])('$name', ({ next, error }) => {
    const found = errorRules(
      [
        { at: '09:00', until: '10:00' },
        { at: next, until: '12:00' },
      ],
      { travel: { 1: 15 * 60 } },
    ).includes('not_enough_travel_time');
    expect(found).toBe(error);
  });

  it('still needs the buffer when travel takes no time', () => {
    const report = validate(
      [
        { at: '09:00', until: '10:00' },
        { at: '10:09', until: '11:00' },
      ],
      { travel: { 1: 0 } },
    );
    expect(report.errors[0]).toMatchObject({
      rule: 'not_enough_travel_time',
      itemIds: ['i0', 'i1'],
      details: { gapMin: 9, travelS: 0, bufferMin: 10, estimated: false },
    });
  });

  it('counts seconds of travel: 15 min 1 s does not fit in a 25-minute gap', () => {
    const report = validate(
      [
        { at: '09:00', until: '10:00' },
        { at: '10:25', until: '11:00' },
      ],
      { travel: { 1: 15 * 60 + 1 } },
    );
    expect(rules(report.errors)).toEqual(['not_enough_travel_time']);
    expect(report.errors[0]?.message).toContain('takes 16 min plus a 10 min buffer');
  });

  it('reports items out of time order', () => {
    const report = validate([
      { at: '14:00', until: '15:00' },
      { at: '09:00', until: '10:00' },
    ]);
    expect(rules(report.errors)).toEqual(['not_enough_travel_time']);
    expect(report.errors[0]?.message).toContain('must be in time order');
  });

  it('does not report an overlapping pair twice', () => {
    const report = validate([
      { at: '09:00', until: '10:00' },
      { at: '09:30', until: '11:00' },
    ]);
    expect(rules(report.errors)).toEqual(['time_overlap']);
  });
});

describe('rule 5: active hours within the most relaxed pace (D37)', () => {
  it.each([
    { name: 'relaxed, exactly 6 h of items', pace: 'relaxed', until: '15:00', error: false },
    { name: 'relaxed, 6 h 1 min', pace: 'relaxed', until: '15:01', error: true },
    { name: 'normal, 8 h', pace: 'normal', until: '17:00', error: false },
    { name: 'normal, 8 h 1 min', pace: 'normal', until: '17:01', error: true },
    { name: 'packed, 10 h', pace: 'packed', until: '19:00', error: false },
    { name: 'packed, 10 h 1 min', pace: 'packed', until: '19:01', error: true },
  ] as const)('$name', ({ pace, until, error }) => {
    const found = errorRules([{ at: '09:00', until }], { members: [member(pace)] }).includes(
      'day_too_long',
    );
    expect(found).toBe(error);
  });

  it('counts travel between items but not free time', () => {
    // 3 h + 3 h of items, a 3-hour lunch break, and 1 s of travel: 6 h 0 min 1 s active.
    const specs = [
      { at: '09:00', until: '12:00' },
      { at: '15:00', until: '18:00' },
    ];
    const relaxed = { members: [member('relaxed')] };
    expect(errorRules(specs, { ...relaxed, travel: { 1: 0 } })).toEqual([]);
    expect(errorRules(specs, { ...relaxed, travel: { 1: 1 } })).toEqual(['day_too_long']);
  });

  it('uses the most relaxed member: a packed and a normal member give 8 h', () => {
    const report = validate([{ at: '09:00', until: '17:30' }], {
      members: [member('packed'), member('normal'), member('packed')],
    });
    expect(report.errors[0]).toMatchObject({
      rule: 'day_too_long',
      details: { limitHours: 8, pace: 'normal', activeS: 8.5 * 3600 },
    });
  });

  it('checks each day on its own', () => {
    const report = validate(
      [
        { at: '09:00', until: '14:00' },
        { day: 2, at: '09:00', until: '16:00' },
      ],
      { members: [member('relaxed')] },
    );
    expect(report.errors.map((issue) => [issue.rule, issue.dayNo])).toEqual([['day_too_long', 2]]);
  });
});

describe('rule 6: the cost per person must fit the lowest member budget', () => {
  // 3 trip days × (stay 1000 + food 500) = 4500, plus item costs.
  const categoryBudgets = { stay: '1000', food: '500' };
  const items = (cost: string | null): Spec[] => [{ at: '09:00', until: '10:00', cost }];

  it.each([
    { name: 'total equals the lowest budget', cost: '500', lowest: '5000', error: false },
    { name: 'total is 0.01 over', cost: '500.01', lowest: '5000', error: true },
    { name: 'a higher budget does not count', cost: '500.01', lowest: '5000.00', error: true },
  ])('$name', ({ cost, lowest, error }) => {
    const report = validate(items(cost), {
      categoryBudgets,
      members: [member('packed', '9000'), member('packed', lowest)],
    });
    expect(rules(report.errors).includes('over_budget')).toBe(error);
    expect(report.totals).toMatchObject({ totalPerPerson: cost === '500' ? '5000.00' : '5000.01' });
  });

  it('is not checked when no member has a budget', () => {
    const report = validate(items('999999'), {
      categoryBudgets,
      members: [member('packed', null)],
    });
    expect(report.errors).toEqual([]);
    expect(report.totals.withinBudget).toBeNull();
  });

  it('says the total is a lower bound when a cost is unknown', () => {
    const report = validate(
      [
        { at: '09:00', until: '10:00', cost: '700' },
        { at: '11:00', until: '12:00', cost: null },
      ],
      { categoryBudgets, members: [member('packed', '5000')] },
    );
    expect(report.errors[0]).toMatchObject({
      rule: 'over_budget',
      details: { totalPerPerson: '5200.00', lowestMemberBudget: '5000.00', isLowerBound: true },
    });
    expect(report.errors[0]?.message).toContain('at least 5200.00 INR');
  });
});

describe('rule 7: the same place twice', () => {
  it.each([
    { name: 'twice on one day', second: { at: '11:00', until: '12:00' }, error: true },
    { name: 'on two different days', second: { day: 2, at: '09:00', until: '10:00' }, error: true },
    {
      name: 'a different place',
      second: { at: '11:00', until: '12:00', place: 'other' },
      error: false,
    },
  ])('$name', ({ second, error }) => {
    const found = errorRules([
      { at: '09:00', until: '10:00', place: 'same' },
      { place: 'same', ...second },
    ]).includes('duplicate_place');
    expect(found).toBe(error);
  });
});

describe('warnings 1 and 4: weather on days with outdoor items', () => {
  const date = dateOfDay(TRIP.startDate, 1);
  const available = (pct: number | null): ForecastFact => ({
    status: 'available',
    forecast: {
      date,
      precipitationProbabilityMax: pct,
      precipitationSumMm: 0,
      temperatureMaxC: 20,
    },
  });

  it.each([
    { name: '59% rain', outdoor: true, fact: available(59), warning: null },
    { name: '60% rain', outdoor: true, fact: available(60), warning: 'rain_risk' },
    { name: '90% rain, indoor only', outdoor: false, fact: available(90), warning: null },
    {
      name: 'beyond the forecast horizon',
      outdoor: true,
      fact: { status: 'not_available_yet', lastForecastDate: '2027-03-30' } as const,
      warning: 'forecast_not_available',
    },
    {
      name: 'weather service failed',
      outdoor: true,
      fact: { status: 'unavailable' } as const,
      warning: 'forecast_not_available',
    },
    {
      name: 'no probability value',
      outdoor: true,
      fact: available(null),
      warning: 'forecast_not_available',
    },
    {
      name: 'a day already past',
      outdoor: true,
      fact: { status: 'past', firstForecastDate: '2027-04-05' } as const,
      warning: null,
    },
  ])('$name', ({ outdoor, fact, warning }) => {
    const report = validate([{ at: '09:00', until: '10:00', outdoor }], {
      forecasts: { [date]: fact },
    });
    const weather = rules(report.warnings).filter((rule) => rule !== 'unknown_cost');
    expect(weather).toEqual(warning === null ? [] : [warning]);
  });

  it('treats a missing forecast as unavailable, and gives the reason', () => {
    const report = validate([{ at: '09:00', until: '10:00', outdoor: true }]);
    expect(report.warnings[0]).toMatchObject({
      rule: 'forecast_not_available',
      dayNo: 1,
      itemIds: ['i0'],
      details: { date: '2027-04-02', reason: 'service_unavailable' },
    });
  });

  it('lists the outdoor items of a rainy day', () => {
    const report = validate(
      [
        { at: '09:00', until: '10:00', outdoor: true },
        { at: '11:00', until: '12:00', outdoor: false },
        { at: '13:00', until: '14:00', outdoor: true },
      ],
      { forecasts: { [date]: available(80) } },
    );
    expect(report.warnings[0]).toMatchObject({ rule: 'rain_risk', itemIds: ['i0', 'i2'] });
    expect(report.warnings[0]?.message).toBe(
      'Day 1 (2027-04-02): 80% chance of rain, and 2 outdoor items are planned.',
    );
  });
});

describe('warning 2: items without a cost', () => {
  it.each([
    { costs: ['100', '0'], warning: false },
    { costs: ['100', null], warning: true },
  ])('costs $costs', ({ costs, warning }) => {
    const report = validate(
      costs.map((cost, index) => ({ at: `1${index}:00`, until: `1${index}:30`, cost })),
    );
    expect(rules(report.warnings).includes('unknown_cost')).toBe(warning);
  });
});

describe('warning 3: estimated travel times', () => {
  it.each([
    { estimated: [], warning: false },
    { estimated: [1], warning: true },
  ])('estimated legs $estimated', ({ estimated, warning }) => {
    const report = validate(
      [
        { at: '09:00', until: '10:00' },
        { at: '11:00', until: '12:00' },
      ],
      { estimated },
    );
    const found = report.warnings.find((issue) => issue.rule === 'estimated_travel_time');
    expect(found !== undefined).toBe(warning);
    if (found) expect(found.itemIds).toEqual(['i1']);
  });
});

describe('warning 5: members without a budget', () => {
  it.each([
    { budgets: ['1000', '2000'], message: null },
    { budgets: ['1000', null], message: '1 member has not entered a budget.' },
    {
      budgets: [null, null],
      message: '2 members have not entered a budget, so the budget cannot be checked.',
    },
  ])('budgets $budgets', ({ budgets, message }) => {
    const report = validate([{ at: '09:00', until: '10:00' }], {
      members: budgets.map((budget, index) => ({
        ...member('packed', budget),
        userId: `u${index}`,
      })),
    });
    const found = report.warnings.find((issue) => issue.rule === 'missing_member_budget');
    expect(found?.message ?? null).toBe(message);
  });
});

describe('dates', () => {
  it('day 1 is the start date', () => {
    expect([1, 2, 3].map((day) => dateOfDay('2027-02-27', day))).toEqual([
      '2027-02-27',
      '2027-02-28',
      '2027-03-01',
    ]);
  });

  it('needs forecasts only for trip days with outdoor items', () => {
    const items = [
      { dayNo: 1, outdoor: false },
      { dayNo: 2, outdoor: true },
      { dayNo: 2, outdoor: true },
      { dayNo: 9, outdoor: true }, // outside the 3-day trip
    ];
    expect(datesNeedingForecast(items, TRIP)).toEqual(['2027-04-03']);
  });
});

it('refuses to validate a plan whose consecutive items have no leg', () => {
  const { items } = build([
    { at: '09:00', until: '10:00' },
    { at: '11:00', until: '12:00' },
  ]);
  expect(() =>
    validatePlan(items, { trip: TRIP, members: [], categoryBudgets: {}, legs: [], forecasts: {} }),
  ).toThrow(/No travel leg/);
});
