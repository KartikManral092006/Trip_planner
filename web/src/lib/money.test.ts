import { describe, expect, it } from 'vitest';
import { readCategoryBudgets } from '../trips/validation.ts';
import { formatMoney, moneyInputValue, parseMoneyInput } from './money.ts';

describe('parseMoneyInput', () => {
  it.each([
    ['15000', '15000'],
    ['15000.5', '15000.5'],
    ['15000.50', '15000.50'],
    ['1,50,000', '150000'], // Indian grouping
    ['150,000', '150000'],
    [' 2 500 ', '2500'],
    ['9999999999.99', '9999999999.99'], // the API's largest amount
    ['0', '0'],
  ])('reads %j as %j', (typed, value) => {
    expect(parseMoneyInput(typed)).toEqual({ ok: true, value });
  });

  it('reads an empty field as no amount', () => {
    expect(parseMoneyInput('  ')).toEqual({ ok: true, value: null });
  });

  it.each(['abc', '₹500', '-500', '1.234', '15000.', '.5', '12345678901', '1e5'])(
    'refuses %j',
    (typed) => {
      expect(parseMoneyInput(typed)).toEqual({
        ok: false,
        error: 'Enter an amount in numbers, such as 15000 or 15000.50.',
      });
    },
  );
});

describe('formatMoney', () => {
  it('writes amounts in the trip currency, with Indian grouping and no ".00"', () => {
    expect(formatMoney('15000.00', 'INR')).toBe('₹15,000');
    expect(formatMoney('150000', 'INR')).toBe('₹1,50,000');
    expect(formatMoney('1500.50', 'INR')).toBe('₹1,500.50');
    expect(formatMoney('1500.50', 'EUR')).toBe('€1,500.50');
  });

  it('keeps every digit of a large amount (no float rounding)', () => {
    expect(formatMoney('9999999999.99', 'INR')).toBe('₹9,99,99,99,999.99');
  });
});

describe('moneyInputValue', () => {
  it('puts an amount back into a field without ".00"', () => {
    expect(moneyInputValue('15000.00')).toBe('15000');
    expect(moneyInputValue('1500.50')).toBe('1500.50');
    expect(moneyInputValue(null)).toBe('');
  });
});

describe('readCategoryBudgets', () => {
  it('reads every field, empty ones as null', () => {
    expect(
      readCategoryBudgets({ stay: '2,500', food: '800', local_transport: '', other: ' ' }),
    ).toEqual({
      ok: true,
      budgets: { stay: '2500', food: '800', local_transport: null, other: null },
    });
  });

  it('names each field with a problem', () => {
    expect(
      readCategoryBudgets({ stay: 'lots', food: '800', local_transport: '-1', other: '' }),
    ).toEqual({
      ok: false,
      errors: {
        stay: 'Enter an amount in numbers, such as 15000 or 15000.50.',
        local_transport: 'Enter an amount in numbers, such as 15000 or 15000.50.',
      },
    });
  });
});
