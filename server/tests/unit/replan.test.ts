import { describe, expect, it } from 'vitest';
import { replanRequest, replanTrigger } from '../../src/agent/replan.ts';

/* The Re-plan button's request, written by the server from the reasons (D78). */

const status = (planErrors: number, weatherAlerts: number) => ({
  needed: true,
  acceptedVersionNo: 3,
  planErrors,
  weatherAlerts,
});

describe('the re-plan request', () => {
  it('names the version and the counts, and nothing a person typed', () => {
    expect(replanRequest(status(2, 0))).toBe(
      'Please re-plan: the accepted plan (version 3) now has 2 errors after a change to the trip. Fix this in a new draft, and keep the rest of the plan where you can.',
    );
    expect(replanRequest(status(0, 1))).toBe(
      'Please re-plan: the forecast now gives a high chance of rain during 1 outdoor item of the accepted plan (version 3). Fix this in a new draft, and keep the rest of the plan where you can.',
    );
    expect(replanRequest(status(1, 2))).toBe(
      'Please re-plan: the accepted plan (version 3) now has 1 error after a change to the trip, and the forecast now gives a high chance of rain during 2 of its outdoor items. Fix this in a new draft, and keep the rest of the plan where you can.',
    );
  });

  it('records errors as a constraint change, even when an alert is open too', () => {
    expect(replanTrigger(status(1, 0))).toBe('constraint_change');
    expect(replanTrigger(status(1, 1))).toBe('constraint_change');
    expect(replanTrigger(status(0, 1))).toBe('forecast_alert');
  });
});
