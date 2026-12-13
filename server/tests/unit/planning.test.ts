import { describe, expect, it } from 'vitest';
import { computeTotals, fromMinorUnits, toMinorUnits } from '../../src/planning/budget.ts';
import {
  clockTimeSchema,
  formatClockTime,
  formatDuration,
  parseClockTime,
} from '../../src/planning/clock.ts';
import { draftPlanSchema } from '../../src/planning/draftPlan.ts';
import { computeLegs, consecutiveStops, type LegStop } from '../../src/planning/legs.ts';
import type { RoutePoint, RoutingProvider, TravelProfile } from '../../src/providers/routing.ts';

// Amounts, times and coordinates here are made-up test inputs.

describe('money in minor units', () => {
  it.each([
    ['0', 0],
    ['1500', 150000],
    ['1500.5', 150050],
    ['1500.05', 150005],
    ['9999999999.99', 999999999999],
  ])('%s ↔ %i', (amount, minor) => {
    expect(toMinorUnits(amount)).toBe(minor);
    expect(toMinorUnits(fromMinorUnits(minor))).toBe(minor);
  });

  it.each(['-1', '1.234', '1,000', '', 'abc'])('refuses %j', (amount) => {
    expect(() => toMinorUnits(amount)).toThrow();
  });

  it('adds exactly: 0.10 + 0.20 is 0.30', () => {
    const totals = computeTotals({
      currency: 'INR',
      tripDays: 1,
      categoryBudgets: {},
      itemCosts: ['0.1', '0.2'],
      memberBudgets: ['0.3'],
    });
    expect(totals.totalPerPerson).toBe('0.30');
    expect(totals.withinBudget).toBe(true);
  });
});

describe('computeTotals', () => {
  const base = {
    currency: 'JPY',
    tripDays: 4,
    categoryBudgets: { stay: '3000', food: '1500.50' },
    itemCosts: ['1000', null, '250.25'],
    memberBudgets: ['30000', null, '20000'],
  };

  it('adds days × category budgets and the known item costs', () => {
    expect(computeTotals(base)).toEqual({
      currency: 'JPY',
      tripDays: 4,
      categoriesPerPerson: '18002.00', // 4 × 4500.50
      knownItemCostsPerPerson: '1250.25',
      totalPerPerson: '19252.25',
      isLowerBound: true,
      lowestMemberBudget: '20000.00',
      withinBudget: true,
    });
  });

  it('is exact, not a lower bound, when every item has a cost', () => {
    expect(computeTotals({ ...base, itemCosts: ['1000'] }).isLowerBound).toBe(false);
  });

  it('has no verdict when nobody entered a budget', () => {
    const totals = computeTotals({ ...base, memberBudgets: [null, null] });
    expect(totals).toMatchObject({ lowestMemberBudget: null, withinBudget: null });
  });

  it('counts unset categories as zero', () => {
    const totals = computeTotals({ ...base, categoryBudgets: {}, itemCosts: [] });
    expect(totals).toMatchObject({ categoriesPerPerson: '0.00', totalPerPerson: '0.00' });
  });
});

describe('clock times', () => {
  it.each([
    ['00:00', 0],
    ['09:30', 570],
    ['23:59', 1439],
  ])('%s is minute %i', (time, minutes) => {
    expect(parseClockTime(time)).toBe(minutes);
    expect(formatClockTime(minutes)).toBe(time);
  });

  it.each(['24:00', '9:30', '09:60', '09:30:00', ''])('refuses %j', (time) => {
    expect(clockTimeSchema.safeParse(time).success).toBe(false);
  });

  it.each([
    [0, '0 min'],
    [1, '1 min'], // rounded up: travel is never understated
    [45 * 60, '45 min'],
    [2 * 3600, '2 h'],
    [3900, '1 h 05 min'],
  ])('%i s reads %s', (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });
});

describe('draft plan input', () => {
  const PLACE = '01a26eff-0000-7000-8000-000000000001';
  const item = (extra: object = {}) => ({
    placeId: PLACE,
    start: '09:00',
    end: '10:00',
    outdoor: false,
    ...extra,
  });
  const issues = (input: unknown) => {
    const result = draftPlanSchema.safeParse(input);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  };

  it('accepts a day whose later items say how to get there', () => {
    const plan = { days: [{ dayNo: 1, items: [item(), item({ travelFromPrevious: 'walking' })] }] };
    expect(issues(plan)).toEqual([]);
  });

  it.each([
    {
      name: 'a later item without a travel mode',
      days: [{ dayNo: 1, items: [item(), item()] }],
      message: /walking" or "driving/,
    },
    {
      name: 'a travel mode on the first item',
      days: [{ dayNo: 1, items: [item({ travelFromPrevious: 'driving' })] }],
      message: /no previous item/,
    },
    {
      name: 'the same day twice',
      days: [
        { dayNo: 1, items: [item()] },
        { dayNo: 1, items: [item()] },
      ],
      message: /only once/,
    },
    {
      name: 'a cost (only members enter costs)',
      days: [{ dayNo: 1, items: [item({ costPerPerson: '100' })] }],
      message: /Unrecognized key/,
    },
    { name: 'day 0', days: [{ dayNo: 0, items: [item()] }], message: />=1/ },
    {
      name: 'a place ID that is not a UUID',
      days: [{ dayNo: 1, items: [item({ placeId: 'x' })] }],
      message: /UUID/,
    },
  ])('refuses $name', ({ days, message }) => {
    expect(issues({ days }).join(' ')).toMatch(message);
  });
});

describe('legs', () => {
  const point = (id: string): RoutePoint => ({ placeId: id, lat: 1, lon: 1 });
  const stop = (key: string, dayNo: number, position: number, mode?: TravelProfile): LegStop => ({
    key,
    dayNo,
    position,
    place: point(key),
    travelFromPrevious: mode,
  });
  const stops = [
    stop('b', 1, 2, 'walking'),
    stop('a', 1, 1),
    stop('d', 2, 1),
    stop('c', 1, 3, 'driving'),
    stop('e', 2, 2, 'driving'),
  ];

  it('pairs consecutive items within each day, never across days', () => {
    expect(consecutiveStops(stops).map(([from, to]) => `${from.key}→${to.key}`)).toEqual([
      'a→b',
      'b→c',
      'd→e',
    ]);
  });

  it('asks the routing provider one leg at a time, with the stated mode', async () => {
    const calls: string[] = [];
    let inFlight = 0;
    const routing: RoutingProvider = {
      async travel(from, to, profile) {
        inFlight += 1;
        expect(inFlight).toBe(1); // sequential (D42)
        calls.push(`${from.placeId}→${to.placeId} ${profile}`);
        await Promise.resolve();
        inFlight -= 1;
        return { durationS: 60, distanceM: 100, estimated: profile === 'driving' };
      },
    };

    const legs = await computeLegs(stops, routing);

    expect(calls).toEqual(['a→b walking', 'b→c driving', 'd→e driving']);
    expect(legs[1]).toEqual({
      fromKey: 'b',
      toKey: 'c',
      profile: 'driving',
      durationS: 60,
      distanceM: 100,
      estimated: true,
    });
  });
});
