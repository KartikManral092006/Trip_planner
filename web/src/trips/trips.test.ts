import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client.ts';
import { destinationChoices } from '../api/trips.ts';
import {
  formatDayCount,
  formatTripDates,
  isDateOnly,
  todayLocal,
  tripLengthDays,
} from '../lib/tripDates.ts';
import { validateNewTrip } from './validation.ts';

const THIN = ' '; // Intl puts thin spaces around the dash of a range across months.

describe('trip dates', () => {
  it('are tested west of UTC (TZ in vite.config.ts)', () => {
    expect(new Date(2027, 0, 15).getTimezoneOffset()).toBe(480);
  });

  it('knows a real calendar date from a lookalike', () => {
    expect(isDateOnly('2027-01-15')).toBe(true);
    expect(isDateOnly('2028-02-29')).toBe(true); // a leap year
    expect(isDateOnly('2027-02-29')).toBe(false);
    expect(isDateOnly('2027-13-01')).toBe(false);
    expect(isDateOnly('2027-1-5')).toBe(false);
    expect(isDateOnly('')).toBe(false);
  });

  it('counts both the first and the last day', () => {
    expect(tripLengthDays('2027-01-15', '2027-01-15')).toBe(1);
    expect(tripLengthDays('2027-01-15', '2027-01-17')).toBe(3);
    expect(tripLengthDays('2026-12-30', '2027-01-02')).toBe(4);
    expect(tripLengthDays('2027-01-17', '2027-01-15')).toBe(-1);
  });

  it('counts across a daylight-saving change without losing a day', () => {
    // Europe and North America change clocks in late March; dates are read at UTC.
    expect(tripLengthDays('2027-03-27', '2027-03-29')).toBe(3);
  });

  it("gives today's date where the person is, not in UTC", () => {
    // 00:30 on 1 January local time is still 31 December in UTC east of Greenwich.
    expect(todayLocal(new Date(2027, 0, 1, 0, 30))).toBe('2027-01-01');
    expect(todayLocal(new Date(2027, 8, 9, 23, 59))).toBe('2027-09-09');
  });

  it('writes date ranges briefly', () => {
    expect(formatTripDates('2027-01-15', '2027-01-17')).toBe('15–17 Jan 2027');
    expect(formatTripDates('2027-01-30', '2027-02-02')).toBe(`30 Jan${THIN}–${THIN}2 Feb 2027`);
    expect(formatTripDates('2026-12-30', '2027-01-02')).toBe(
      `30 Dec 2026${THIN}–${THIN}2 Jan 2027`,
    );
    expect(formatTripDates('2027-01-15', '2027-01-15')).toBe('15 Jan 2027');
    expect(formatDayCount(1)).toBe('1 day');
    expect(formatDayCount(3)).toBe('3 days');
  });
});

describe('validateNewTrip', () => {
  const good = {
    title: 'Goa after exams',
    destination: 'Goa',
    startDate: '2027-05-20',
    endDate: '2027-05-24',
  };

  it('accepts a good trip', () => {
    expect(validateNewTrip(good)).toEqual({});
  });

  it('asks for every field', () => {
    expect(validateNewTrip({ title: ' ', destination: '', startDate: '', endDate: '' })).toEqual({
      title: 'Give the trip a name.',
      destination: 'Enter where the trip goes.',
      startDate: 'Enter the first day of the trip.',
      endDate: 'Enter the last day of the trip.',
    });
  });

  it('uses the API limits on length', () => {
    expect(validateNewTrip({ ...good, title: 'a'.repeat(100) })).toEqual({});
    expect(validateNewTrip({ ...good, title: 'a'.repeat(101) }).title).toBe(
      'Use at most 100 characters.',
    );
    expect(validateNewTrip({ ...good, destination: 'a'.repeat(201) }).destination).toBe(
      'Use at most 200 characters.',
    );
  });

  it('wants the last day on or after the first', () => {
    expect(validateNewTrip({ ...good, endDate: '2027-05-19' }).endDate).toBe(
      'The last day must be on or after the first day.',
    );
    expect(validateNewTrip({ ...good, endDate: '2027-05-20' })).toEqual({});
  });

  it('allows trips of up to 30 days', () => {
    expect(validateNewTrip({ ...good, endDate: '2027-06-18' })).toEqual({});
    expect(validateNewTrip({ ...good, endDate: '2027-06-19' }).endDate).toBe(
      'A trip can be at most 30 days long (this one is 31).',
    );
  });
});

describe('destinationChoices', () => {
  const ambiguous = (details: unknown) =>
    new ApiError(409, 'DESTINATION_AMBIGUOUS', 'Several places match.', details);
  const springfield = {
    ref: 'nominatim:R123',
    name: 'Springfield',
    displayName: 'Springfield, Illinois, United States',
    kind: 'boundary:administrative',
    placeType: 'city',
  };

  it('reads the places from a 409 answer', () => {
    expect(destinationChoices(ambiguous({ candidates: [springfield] }))).toEqual([springfield]);
  });

  it('accepts a place whose kind the answer does not say (D74)', () => {
    const unnamed = { ...springfield, placeType: null };
    expect(destinationChoices(ambiguous({ candidates: [unnamed] }))).toEqual([unnamed]);
  });

  it('skips an entry whose placeType is neither a string nor null', () => {
    const noPlaceType: Record<string, unknown> = { ...springfield };
    delete noPlaceType.placeType;
    expect(
      destinationChoices(
        ambiguous({ candidates: [springfield, { ...springfield, placeType: 5 }, noPlaceType] }),
      ),
    ).toEqual([springfield]);
  });

  it('skips malformed entries, and gives null when none is left', () => {
    expect(destinationChoices(ambiguous({ candidates: [springfield, { ref: 1 }] }))).toEqual([
      springfield,
    ]);
    expect(destinationChoices(ambiguous({ candidates: [{ ref: 1 }] }))).toBeNull();
    expect(destinationChoices(ambiguous(undefined))).toBeNull();
  });

  it('gives null for any other error, even one carrying candidates', () => {
    expect(
      destinationChoices(
        new ApiError(422, 'DESTINATION_REF_INVALID', 'Not a match.', { candidates: [springfield] }),
      ),
    ).toBeNull();
    expect(destinationChoices(new ApiError(422, 'DESTINATION_NOT_FOUND', 'No place.'))).toBeNull();
    expect(destinationChoices(new Error('boom'))).toBeNull();
  });
});
