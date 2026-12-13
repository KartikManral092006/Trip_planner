import { describe, expect, it } from 'vitest';
import {
  findTripDatesProblem,
  formatDateOnly,
  parseDateOnly,
  tripLengthDays,
} from '../../src/domain/dates.ts';
import { formatMoney, moneySchema } from '../../src/domain/money.ts';
import { pickSuccessor, type MemberCandidate } from '../../src/domain/ownership.ts';

describe('trip dates', () => {
  it('counts both ends and ignores the local time zone', () => {
    expect(tripLengthDays(parseDateOnly('2027-04-02'), parseDateOnly('2027-04-02'))).toBe(1);
    expect(tripLengthDays(parseDateOnly('2027-03-27'), parseDateOnly('2027-03-29'))).toBe(3);
    expect(formatDateOnly(parseDateOnly('2027-12-31'))).toBe('2027-12-31');
  });

  it('allows 30 days and refuses 31 or an end before the start', () => {
    const d = parseDateOnly;
    expect(findTripDatesProblem(d('2027-01-01'), d('2027-01-30'))).toBeUndefined();
    expect(findTripDatesProblem(d('2027-01-01'), d('2027-01-31'))).toMatch(/30 days/);
    expect(findTripDatesProblem(d('2027-01-02'), d('2027-01-01'))).toMatch(/on or after/);
  });
});

describe('money', () => {
  it.each(['0', '1500', '1500.5', '1500.50', '9999999999.99'])('accepts %s', (value) => {
    expect(moneySchema.safeParse(value).success).toBe(true);
  });

  it.each(['', '-1', '1.005', '1e3', '12345678901', ' 15', '1,500'])('rejects "%s"', (value) => {
    expect(moneySchema.safeParse(value).success).toBe(false);
  });

  it('formats to two decimals and keeps null', () => {
    expect(formatMoney({ toFixed: (digits: number) => (15).toFixed(digits) })).toBe('15.00');
    expect(formatMoney(null)).toBeNull();
  });
});

describe('pickSuccessor', () => {
  const member = (
    userId: string,
    role: MemberCandidate['role'],
    joined: string,
  ): MemberCandidate => ({
    userId,
    role,
    joinedAt: new Date(joined),
  });

  it('prefers editors over viewers, then whoever joined first', () => {
    const successor = pickSuccessor([
      member('v-early', 'viewer', '2027-01-01'),
      member('e-late', 'editor', '2027-01-05'),
      member('e-early', 'editor', '2027-01-03'),
    ]);

    expect(successor?.userId).toBe('e-early');
  });

  it('falls back to the longest-standing viewer', () => {
    expect(
      pickSuccessor([member('v2', 'viewer', '2027-01-02'), member('v1', 'viewer', '2027-01-01')])
        ?.userId,
    ).toBe('v1');
  });

  it('breaks exact ties by user ID, so the result does not depend on row order', () => {
    const a = member('a', 'editor', '2027-01-01');
    const b = member('b', 'editor', '2027-01-01');

    expect(pickSuccessor([b, a])?.userId).toBe('a');
    expect(pickSuccessor([a, b])?.userId).toBe('a');
  });

  it('returns undefined when no one else is in the trip', () => {
    expect(pickSuccessor([])).toBeUndefined();
  });
});
