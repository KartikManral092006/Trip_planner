import { describe, expect, it } from 'vitest';
import type { PlanIssue } from '../api/plans.ts';
import { aPlan, aPlanItem, aPlanSummary } from '../test/fakeApi.ts';
import {
  chooseVersion,
  dayHeading,
  dayIssues,
  describeLeg,
  describeWeather,
  itemMarkers,
  planDays,
} from './planView.ts';

const summary = (versionNo: number, status: 'draft' | 'accepted' | 'superseded') =>
  aPlanSummary(aPlan({ id: `p${versionNo}`, versionNo, status }));

describe('chooseVersion', () => {
  const plans = [summary(3, 'draft'), summary(2, 'accepted'), summary(1, 'superseded')];

  it('shows the version asked for in the address', () => {
    expect(chooseVersion(plans, '1')?.id).toBe('p1');
    expect(chooseVersion(plans, '3')?.id).toBe('p3');
  });

  it('otherwise shows the accepted plan, or else the newest version', () => {
    expect(chooseVersion(plans, null)?.id).toBe('p2');
    expect(chooseVersion(plans, '9')?.id).toBe('p2');
    expect(chooseVersion(plans, '2abc')?.id).toBe('p2');
    // Only plain digits name a version: the address has one way to say each.
    expect(chooseVersion(plans, '1.0')?.id).toBe('p2');
    expect(chooseVersion(plans, ' 1')?.id).toBe('p2');
    expect(chooseVersion(plans, '')?.id).toBe('p2');
    expect(chooseVersion([summary(2, 'draft'), summary(1, 'superseded')], null)?.id).toBe('p2');
    expect(chooseVersion([], '1')).toBeNull();
  });
});

describe('planDays', () => {
  it('lists every day of the trip, with the empty ones', () => {
    const item = aPlanItem({ id: 'i1' });
    const days = planDays(
      { startDate: '2027-01-30', endDate: '2027-02-01' },
      { days: [{ dayNo: 2, date: '2027-01-31', items: [item] }] },
    );
    expect(days).toEqual([
      { dayNo: 1, date: '2027-01-30', items: [] },
      { dayNo: 2, date: '2027-01-31', items: [item] },
      { dayNo: 3, date: '2027-02-01', items: [] },
    ]);
  });

  it('keeps a day outside the trip, in order, so its items still show', () => {
    const days = planDays(
      { startDate: '2027-01-15', endDate: '2027-01-15' },
      {
        days: [
          { dayNo: 4, date: '2027-01-18', items: [aPlanItem({ id: 'i2' })] },
          { dayNo: 3, date: '2027-01-17', items: [aPlanItem({ id: 'i1' })] },
        ],
      },
    );
    expect(days.map((day) => [day.dayNo, day.date, day.items.length])).toEqual([
      [1, '2027-01-15', 0],
      [3, '2027-01-17', 1],
      [4, '2027-01-18', 1],
    ]);
  });
});

describe('findings by item and by day', () => {
  const issue = (rule: string, extra: Partial<PlanIssue> = {}): PlanIssue => ({
    rule,
    message: `${rule} message`,
    ...extra,
  });
  const plan = aPlan({
    id: 'p1',
    validation: {
      ...aPlan({ id: 'p0' }).validation,
      errors: [
        issue('time_overlap', { dayNo: 1, itemIds: ['a', 'b'] }),
        issue('time_overlap', { dayNo: 1, itemIds: ['b', 'c'] }),
        issue('day_too_long', { dayNo: 1, itemIds: ['a', 'b', 'c'] }),
        issue('over_budget'),
      ],
      warnings: [
        issue('rain_risk', { dayNo: 2, itemIds: ['d'] }),
        issue('unknown_cost', { itemIds: ['a'] }),
        issue('duplicate_place', { itemIds: ['d'] }),
      ],
    },
  });

  it('labels the items a finding names, once per kind of finding', () => {
    const markers = itemMarkers(plan);
    expect(markers.get('a')).toEqual([{ kind: 'error', label: 'Overlaps another item' }]);
    expect(markers.get('b')).toEqual([{ kind: 'error', label: 'Overlaps another item' }]);
    expect(markers.get('d')).toEqual([{ kind: 'warning', label: 'Planned more than once' }]);
    // Whole-day findings and those shown elsewhere (cost, budget) mark no item.
    expect([...markers.keys()].sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts findings about a whole day with that day', () => {
    const byDay = dayIssues(plan);
    expect(byDay.get(1)).toEqual([{ kind: 'error', message: 'day_too_long message' }]);
    expect(byDay.get(2)).toEqual([{ kind: 'warning', message: 'rain_risk message' }]);
    expect([...byDay.keys()]).toEqual([1, 2]);
  });
});

describe('describeLeg', () => {
  it('marks every travel time as an estimate, and a straight-line guess as such', () => {
    const leg = {
      profile: 'driving',
      durationS: 1_380,
      distanceM: 8_449,
      estimated: false,
    } as const;
    expect(describeLeg(leg)).toBe('Estimated 23 min by car, 8.4 km');
    expect(describeLeg({ ...leg, profile: 'walking', durationS: 4_000 })).toBe(
      'Estimated 1 h 7 min on foot, 8.4 km',
    );
    expect(describeLeg({ ...leg, estimated: true })).toBe(
      'Straight-line guess: 23 min by car, 8.4 km (the routing service was unavailable)',
    );
    // Never "0 min" for a short hop, and never rounded up to a minute it does not take.
    expect(describeLeg({ ...leg, durationS: 20, distanceM: 90 })).toBe(
      'Estimated under 1 min by car, 0.1 km',
    );
    expect(describeLeg({ ...leg, durationS: 30, distanceM: 90 })).toBe(
      'Estimated 1 min by car, 0.1 km',
    );
  });
});

describe('dayHeading', () => {
  it('names the day and its date, read at UTC', () => {
    expect(dayHeading(1, '2027-01-15')).toBe('Day 1, Friday 15 Jan');
    expect(dayHeading(12, '2027-03-01')).toBe('Day 12, Monday 1 Mar');
  });
});

describe('describeWeather', () => {
  const day = { dayNo: 1, date: '2027-01-15' };
  it('says what the forecast has, or why there is none', () => {
    expect(
      describeWeather({
        ...day,
        status: 'available',
        rainChancePct: 20,
        precipitationMm: 0.2,
        maxTemperatureC: 23.5,
      }),
    ).toBe('Forecast: up to 24°C, 20% chance of rain.');
    expect(
      describeWeather({
        ...day,
        status: 'available',
        rainChancePct: null,
        precipitationMm: null,
        maxTemperatureC: 18.2,
      }),
    ).toBe('Forecast: up to 18°C.');
    expect(
      describeWeather({
        ...day,
        status: 'available',
        rainChancePct: null,
        precipitationMm: null,
        maxTemperatureC: null,
      }),
    ).toBe('Forecast has no values for this day.');
    expect(
      describeWeather({ ...day, status: 'not_available_yet', lastForecastDate: '2026-12-29' }),
    ).toBe('No forecast yet: forecasts currently reach 29 Dec.');
    expect(describeWeather({ ...day, status: 'unavailable' })).toBe(
      'Weather unavailable right now.',
    );
    expect(describeWeather({ ...day, status: 'past' })).toBeNull();
    expect(describeWeather(undefined)).toBeNull();
  });
});
