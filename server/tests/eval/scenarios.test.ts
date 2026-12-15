import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESTINATIONS, parseScenarios } from '../../../eval/scenarios.ts';

/* The scenario format (PLAN.md section 12, D81). The human writes eval/scenarios.json. */

const EXAMPLE = readFileSync(
  new URL('../../../eval/scenarios.example.json', import.meta.url),
  'utf8',
);

const valid = () => ({
  id: 'jaipur-easy',
  destination: 'jaipur',
  startsInDays: 5,
  lengthDays: 3,
  members: [
    { budgetPerPerson: '25000', pace: 'normal', interests: ['history'] },
    { budgetPerPerson: null, pace: 'relaxed', interests: [] },
  ],
  categoryBudgets: { stay: '2000', food: '800', local_transport: null, other: null },
  request: 'Plan three days with forts.',
  impossible: false,
});

const problemsOf = (scenarios: unknown[]) => {
  const parsed = parseScenarios(JSON.stringify(scenarios));
  return parsed.ok ? [] : parsed.problems;
};

describe('scenario files', () => {
  it('read the example file, defaulting the currency', () => {
    const parsed = parseScenarios(EXAMPLE);
    expect(parsed).toMatchObject({ ok: true });
    if (!parsed.ok) return;
    expect(parsed.scenarios.map((s) => s.destination)).toEqual(['jaipur', 'kyoto', 'rishikesh']);
    expect(parsed.scenarios.filter((s) => s.impossible)).toHaveLength(1);
    const noCurrency = parseScenarios(JSON.stringify([valid()]));
    expect(noCurrency.ok && noCurrency.scenarios[0]?.currency).toBe('INR');
  });

  it.each([
    ['one member', { members: [valid().members[0]] }, 'members: Too small'],
    [
      'six members',
      { members: Array.from({ length: 6 }, () => valid().members[0]) },
      'members: Too big',
    ],
    ['another destination', { destination: 'goa' }, 'destination'],
    [
      'an amount with a comma',
      { categoryBudgets: { ...valid().categoryBudgets, stay: '2,000' } },
      'categoryBudgets.stay',
    ],
    ['a trip over 30 days', { lengthDays: 31 }, 'lengthDays'],
    ['a start in the past', { startsInDays: -1 }, 'startsInDays'],
    ['an empty request', { request: '   ' }, 'request'],
    ['an id with spaces', { id: 'Jaipur easy' }, 'id: Use lowercase letters'],
    ['a field the format does not have', { budget: 5000 }, 'budget'],
  ])('refuse %s, naming the scenario', (_case, change, expected) => {
    const problems = problemsOf([valid(), { ...valid(), id: 'second', ...change }]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^scenario 2/);
    expect(problems[0]).toContain(expected);
  });

  it('refuse an unknown interest and an interest listed twice', () => {
    const member = (interests: string[]) => ({ ...valid().members[0], interests });
    expect(problemsOf([{ ...valid(), members: [member(['karaoke']), member([])] }])[0]).toContain(
      'members.0.interests.0',
    );
    expect(
      problemsOf([{ ...valid(), members: [member(['food', 'food']), member([])] }])[0],
    ).toContain('List each interest once.');
  });

  it('refuse an id used twice, and say what is wrong with text that is not JSON', () => {
    expect(problemsOf([valid(), valid()])).toEqual([
      'scenario 2 (jaipur-easy), id: This id is used twice.',
    ]);
    const notJson = parseScenarios('[{"id": ');
    expect(notJson).toMatchObject({ ok: false });
    expect(!notJson.ok && notJson.problems[0]).toMatch(/^Not valid JSON/);
    expect(problemsOf([])).toHaveLength(1);
  });
});

describe('the pinned destinations', () => {
  it.each(Object.entries(DESTINATIONS))('%s: its point lies inside its area', (_key, place) => {
    expect(place.ref).toMatch(/^nominatim:[NWR]\d+$/);
    expect(place.lat).toBeGreaterThan(place.bbox.south);
    expect(place.lat).toBeLessThan(place.bbox.north);
    expect(place.lon).toBeGreaterThan(place.bbox.west);
    expect(place.lon).toBeLessThan(place.bbox.east);
  });
});
