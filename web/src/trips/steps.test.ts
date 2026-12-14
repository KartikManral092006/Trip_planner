import { describe, expect, it } from 'vitest';
import { multilineTextProblem } from '../lib/plainText.ts';
import { MAX_RETRY_MS, reconnectDelayMs } from './liveUpdates.ts';
import { aRunStep as aStep } from '../test/fakeApi.ts';
import { formatMinutes } from '../lib/duration.ts';
import { describeSteps, lastSavedVersion, runOutcome, savedADraft } from './steps.ts';

const modelStep = (stepNo: number, ok = true) =>
  aStep({
    stepNo,
    kind: 'model',
    ok,
    result: ok
      ? { finishReason: 'tool_calls', toolCalls: ['search_places'], content: null }
      : { error: { kind: 'rate_limit' } },
  });

const fortSearch = aStep({
  stepNo: 2,
  toolName: 'search_places',
  args: { category: 'castle' },
  result: {
    places: [
      { placeId: 'amber-fort', name: 'Amber Fort', category: 'historic:castle', distanceKm: 11 },
      {
        placeId: 'nahargarh-fort',
        name: 'Nahargarh Fort',
        category: 'historic:castle',
        distanceKm: 6.1,
      },
    ],
  },
});

describe('describeSteps', () => {
  it('describes each tool in words, leaving out model replies that worked', () => {
    const lines = describeSteps(
      [
        modelStep(1),
        fortSearch,
        aStep({
          stepNo: 3,
          toolName: 'search_places',
          args: { name: 'Hawa Mahal' },
          result: { places: [{ placeId: 'hawa-mahal', name: 'Hawa Mahal' }] },
        }),
        aStep({
          stepNo: 4,
          toolName: 'search_places',
          args: { category: 'waterfall' },
          result: { places: [], note: 'No places found.' },
        }),
        aStep({ stepNo: 5, toolName: 'get_trip_context', args: {}, result: { days: [] } }),
        aStep({
          stepNo: 6,
          toolName: 'get_travel_time',
          args: { fromPlaceId: 'amber-fort', toPlaceId: 'hawa-mahal', profile: 'driving' },
          result: {
            fromPlaceId: 'amber-fort',
            toPlaceId: 'hawa-mahal',
            profile: 'driving',
            durationMin: 75,
            distanceKm: 11.4,
          },
        }),
        aStep({
          stepNo: 7,
          toolName: 'get_forecast',
          args: { date: '2027-01-16' },
          result: {
            date: '2027-01-16',
            status: 'available',
            rainChancePct: 20,
            precipitationMm: 0.4,
            maxTemperatureC: 23.6,
          },
        }),
        aStep({
          stepNo: 8,
          toolName: 'save_draft_plan',
          result: {
            planId: 'p1',
            versionNo: 2,
            verdict: 'No errors.',
            errors: [],
            warnings: [{ rule: 'rain', message: 'Rain likely.' }],
          },
        }),
        aStep({
          stepNo: 9,
          toolName: 'finish',
          args: { summary: 'Done.' },
          result: { ended: true },
        }),
      ],
      'Jaipur',
    );
    expect(lines).toEqual([
      {
        stepNo: 2,
        action: 'Searching places: castles in Jaipur',
        outcome: 'Found 2 places.',
        ok: true,
      },
      { stepNo: 3, action: 'Searching places: “Hawa Mahal”', outcome: 'Found 1 place.', ok: true },
      {
        stepNo: 4,
        action: 'Searching places: waterfalls in Jaipur',
        outcome: 'Found none.',
        ok: true,
      },
      {
        stepNo: 5,
        action: "Reading the trip's dates, budgets and everyone's preferences",
        outcome: null,
        ok: true,
      },
      {
        stepNo: 6,
        action: 'Checking travel time: Amber Fort to Hawa Mahal',
        outcome: 'Estimated 1 h 15 min by car, 11.4 km.',
        ok: true,
      },
      {
        stepNo: 7,
        action: 'Checking the weather for 16 Jan',
        outcome: 'Forecast: up to 24°C, 20% chance of rain.',
        ok: true,
      },
      {
        stepNo: 8,
        action: 'Saving a draft plan',
        outcome: 'Saved as version 2: no errors, 1 warning.',
        ok: true,
      },
      { stepNo: 9, action: 'Writing a summary for the group', outcome: null, ok: true },
    ]);
  });

  it('puts the steps in the order they happened', () => {
    const lines = describeSteps(
      [
        aStep({ stepNo: 3, toolName: 'finish' }),
        aStep({ stepNo: 1, toolName: 'get_trip_context' }),
      ],
      'Jaipur',
    );
    expect(lines.map((line) => line.stepNo)).toEqual([1, 3]);
  });

  it('says a step did not work without showing the message meant for the model', () => {
    const [model, tool] = describeSteps(
      [
        modelStep(1, false),
        aStep({
          stepNo: 2,
          toolName: 'get_travel_time',
          ok: false,
          args: { fromPlaceId: 'amber-fort', toPlaceId: 'city-palace', profile: 'walking' },
          result: { error: { code: 'save_first', message: 'Save a draft first.' } },
        }),
      ],
      'Jaipur',
    );
    expect(model).toEqual({
      stepNo: 1,
      action: 'Waiting for the language model',
      outcome: 'It did not answer.',
      ok: false,
    });
    // No search named these places, so their short IDs stand in for the names.
    expect(tool).toEqual({
      stepNo: 2,
      action: 'Checking travel time: amber-fort to city-palace',
      outcome: "Didn't work.",
      ok: false,
    });
  });

  it('uses names only from searches that worked', () => {
    const failedSearch = { ...fortSearch, stepNo: 1, ok: false };
    const [, travel] = describeSteps(
      [
        failedSearch,
        aStep({
          stepNo: 2,
          toolName: 'get_travel_time',
          args: { fromPlaceId: 'amber-fort', toPlaceId: 'nahargarh-fort' },
        }),
      ],
      'Jaipur',
    );
    expect(travel?.action).toBe('Checking travel time: amber-fort to nahargarh-fort');
  });

  it('marks walking times and leaves out a missing distance', () => {
    const [line] = describeSteps(
      [
        aStep({
          stepNo: 1,
          toolName: 'get_travel_time',
          args: {},
          result: { profile: 'walking', durationMin: 45 },
        }),
      ],
      'Jaipur',
    );
    expect(line).toMatchObject({
      action: 'Checking travel time',
      outcome: 'Estimated 45 min on foot.',
    });
  });

  it('says what the weather lookup found when there is no forecast', () => {
    const forecastOf = (result: unknown, date: unknown = '2027-03-01') =>
      describeSteps(
        [aStep({ stepNo: 1, toolName: 'get_forecast', args: { date }, result })],
        'Jaipur',
      )[0];
    expect(
      forecastOf({ status: 'not_available_yet', lastForecastDate: '2027-01-01' }),
    ).toMatchObject({
      action: 'Checking the weather for 1 Mar',
      outcome: 'No forecast yet: the day is too far ahead.',
    });
    expect(forecastOf({ status: 'past' })?.outcome).toBe('That day has passed.');
    expect(
      forecastOf({ status: 'available', maxTemperatureC: null, rainChancePct: 55 })?.outcome,
    ).toBe('Forecast: 55% chance of rain.');
    expect(forecastOf({ status: 'available' })?.outcome).toBe('Forecast found.');
    expect(forecastOf(null, 'soon')).toEqual({
      stepNo: 1,
      action: 'Checking the weather',
      outcome: null,
      ok: true,
    });
  });

  it('counts the errors and warnings of a saved draft', () => {
    const saved = (errors: number, warnings: number) =>
      describeSteps(
        [
          aStep({
            stepNo: 1,
            toolName: 'save_draft_plan',
            result: {
              versionNo: 3,
              errors: Array.from({ length: errors }, () => ({ rule: 'budget', message: '' })),
              warnings: Array.from({ length: warnings }, () => ({ rule: 'rain', message: '' })),
            },
          }),
        ],
        'Jaipur',
      )[0]?.outcome;
    expect(saved(0, 0)).toBe('Saved as version 3: no problems found.');
    expect(saved(1, 0)).toBe('Saved as version 3: 1 error.');
    expect(saved(2, 3)).toBe('Saved as version 3: 2 errors, 3 warnings.');
  });

  it('describes unexpected shapes in general words, never raw', () => {
    const lines = describeSteps(
      [
        aStep({ stepNo: 1, toolName: 'search_places', args: 'castle', result: [] }),
        aStep({ stepNo: 2, toolName: 'search_places', args: { category: 'night_market' } }),
        aStep({ stepNo: 3, toolName: 'save_draft_plan', result: { versionNo: 1 } }),
        aStep({ stepNo: 4, toolName: 'book_hotel' }),
        aStep({ stepNo: 5, toolName: null }),
        aStep({ stepNo: 6, toolName: 'search_places', args: { name: 'x'.repeat(200) } }),
      ],
      'Jaipur',
    );
    expect(lines.map(({ action, outcome }) => [action, outcome])).toEqual([
      ['Searching places', null],
      ['Searching places: night market in Jaipur', null],
      ['Saving a draft plan', null],
      ['Using a tool: book_hotel', null],
      ['Using a tool', null],
      [`Searching places: “${'x'.repeat(79)}…”`, null],
    ]);
  });
});

describe('formatMinutes', () => {
  it('writes minutes and hours', () => {
    expect(formatMinutes(0)).toBe('0 min');
    expect(formatMinutes(59)).toBe('59 min');
    expect(formatMinutes(60)).toBe('1 h');
    expect(formatMinutes(125)).toBe('2 h 5 min');
  });
});

describe('savedADraft', () => {
  it('is true only when a save worked', () => {
    expect(savedADraft([aStep({ stepNo: 1, toolName: 'save_draft_plan' })])).toBe(true);
    expect(savedADraft([aStep({ stepNo: 1, toolName: 'save_draft_plan', ok: false })])).toBe(false);
    expect(savedADraft([fortSearch])).toBe(false);
  });
});

describe('lastSavedVersion', () => {
  const save = (stepNo: number, versionNo: unknown, ok = true) =>
    aStep({ stepNo, toolName: 'save_draft_plan', ok, result: ok ? { versionNo } : { error: 'x' } });

  it('is the version of the last save that worked, in step order', () => {
    expect(lastSavedVersion([save(5, 3), save(2, 2)])).toBe(3);
    expect(lastSavedVersion([save(2, 2), save(5, 3, false)])).toBe(2);
    // A save that failed never counts, whatever its result holds.
    expect(
      lastSavedVersion([
        save(2, 2),
        aStep({ stepNo: 5, toolName: 'save_draft_plan', ok: false, result: { versionNo: 3 } }),
      ]),
    ).toBe(2);
    // A save whose result has no usable number keeps the one before it.
    expect(lastSavedVersion([save(2, 2), save(5, 'three')])).toBe(2);
  });

  it('is null when no save worked', () => {
    expect(lastSavedVersion([fortSearch, save(3, 1, false)])).toBeNull();
    expect(lastSavedVersion([])).toBeNull();
  });
});

describe('runOutcome', () => {
  it('says how each run stands or ended', () => {
    const cases: [Parameters<typeof runOutcome>[0], string][] = [
      [{ status: 'running', stopReason: null }, 'Working on it…'],
      [{ status: 'succeeded', stopReason: 'finished' }, 'Finished.'],
      [{ status: 'succeeded', stopReason: 'replied' }, 'Finished.'],
      [{ status: 'stopped', stopReason: 'user_stop' }, 'Stopped by a member of the group.'],
      [
        { status: 'failed', stopReason: 'step_limit' },
        'Stopped early: it used all the steps one request may take.',
      ],
      [{ status: 'failed', stopReason: 'time_limit' }, 'Stopped early: it ran out of time.'],
      [
        { status: 'failed', stopReason: 'token_limit' },
        'Stopped early: it wrote as much as one request may.',
      ],
      [
        { status: 'failed', stopReason: 'llm_error' },
        'Stopped early: the language model service did not answer. Try again later.',
      ],
      [
        { status: 'failed', stopReason: 'server_shutdown' },
        'Stopped early: the server restarted while it was working.',
      ],
      [
        { status: 'failed', stopReason: 'server_restart' },
        'Stopped early: the server restarted while it was working.',
      ],
      [
        { status: 'failed', stopReason: 'internal_error' },
        'Stopped early: something went wrong on the server.',
      ],
    ];
    for (const [run, text] of cases) expect(runOutcome(run), run.stopReason ?? '').toBe(text);
  });
});

describe('reconnectDelayMs', () => {
  it('doubles from about a second up to 30 s, at a random point in the upper half', () => {
    const lowest = () => 0;
    const highest = () => 1;
    expect([0, 1, 2, 3, 4, 5, 6].map((failures) => reconnectDelayMs(failures, lowest))).toEqual([
      500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000,
    ]);
    expect([0, 1, 4, 5, 20].map((failures) => reconnectDelayMs(failures, highest))).toEqual([
      1_000,
      2_000,
      16_000,
      MAX_RETRY_MS,
      MAX_RETRY_MS,
    ]);
    expect(reconnectDelayMs(2, () => 0.5)).toBe(3_000);
  });
});

describe('multilineTextProblem', () => {
  const check = (value: string) => multilineTextProblem(value, 10, 'Write something.');

  it('allows line breaks and tabs, as the API does', () => {
    expect(check('two\nlines')).toBeUndefined();
    expect(check('a\r\nb\tc')).toBeUndefined();
  });

  it('refuses empty text, other control characters and too much text', () => {
    expect(check('  \n ')).toBe('Write something.');
    expect(check('bell\u0007')).toBe('Use letters, numbers and punctuation only.');
    expect(check('escape\u001b')).toBe('Use letters, numbers and punctuation only.');
    // Counted after trimming, as the API counts.
    expect(check(`  ${'a'.repeat(10)}  `)).toBeUndefined();
    expect(check('a'.repeat(11))).toBe('Use at most 10 characters (this has 11).');
    expect(multilineTextProblem('a'.repeat(1_001), 1_000, '')).toBe(
      'Use at most 1,000 characters (this has 1,001).',
    );
  });
});
