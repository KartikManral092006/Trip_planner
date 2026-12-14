import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { DayForecast, Plan, PlanTotals } from '../../api/plans.ts';
import type { MemberRole } from '../../api/trips.ts';
import {
  aPlan,
  aPlanItem,
  aPlanSummary,
  apiError,
  aTrip,
  deferred,
  fakeApi,
  signedIn,
  type Route,
} from '../../test/fakeApi.ts';
import { FakeEventSource } from '../../test/fakeEventSource.ts';
import { renderApp } from '../../test/renderApp.tsx';

const AMBER = aPlanItem({
  id: 'i1',
  place: {
    id: 'place-amber',
    name: 'Amber Fort',
    localName: 'आमेर का किला',
    category: 'historic:castle',
    lat: 26.9855,
    lon: 75.8513,
    address: 'Amer, Jaipur, Rajasthan, India',
  },
  start: '09:00',
  end: '10:30',
  outdoor: true,
  costPerPerson: '500.00',
  costSource: 'user',
  notes: 'Tickets at the gate',
});
const HAWA = aPlanItem({
  id: 'i2',
  position: 2,
  place: { ...AMBER.place, id: 'place-hawa', name: 'Hawa Mahal', localName: null, address: '' },
  start: '11:00',
  end: '12:00',
  travelFromPrevious: { profile: 'driving', durationS: 1_380, distanceM: 8_449, estimated: false },
});
const CITY_PALACE = aPlanItem({
  id: 'i3',
  place: { ...AMBER.place, id: 'place-city', name: 'City Palace', localName: null },
});
const BAZAAR = aPlanItem({
  id: 'i4',
  position: 2,
  place: { ...AMBER.place, id: 'place-bazaar', name: 'Johari Bazaar', localName: null },
  start: '12:00',
  end: '13:00',
  travelFromPrevious: { profile: 'walking', durationS: 900, distanceM: 1_100, estimated: true },
});

const JAL_MAHAL = aPlanItem({
  id: 'i5',
  position: 3,
  place: { ...AMBER.place, id: 'place-jal', name: 'Jal Mahal', localName: null },
  start: '15:00',
  end: '16:00',
});

const PLAN = aPlan({
  id: 'p1',
  days: [
    { dayNo: 1, date: '2027-01-15', items: [AMBER, HAWA] },
    { dayNo: 3, date: '2027-01-17', items: [CITY_PALACE, BAZAAR, JAL_MAHAL] },
  ],
});

const FORECAST: DayForecast[] = [
  {
    dayNo: 1,
    date: '2027-01-15',
    status: 'available',
    rainChancePct: 20,
    precipitationMm: 0.4,
    maxTemperatureC: 23.6,
  },
  { dayNo: 2, date: '2027-01-16', status: 'not_available_yet', lastForecastDate: '2027-01-15' },
  { dayNo: 3, date: '2027-01-17', status: 'unavailable' },
];

const plansReply = (...plans: Plan[]) => ({
  status: 200,
  body: { plans: plans.map(aPlanSummary) },
});
const planReply = (plan: Plan) => ({ status: 200, body: { plan } });

function planApi(
  options: {
    role?: MemberRole;
    plans?: Plan[];
    planRoutes?: Record<string, Route>;
    listRoute?: Route;
    forecast?: Route;
    extra?: Record<string, Route>;
  } = {},
) {
  const plans = options.plans ?? [PLAN];
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips': { status: 200, body: { trips: [] } },
    'GET /api/trips/t3': {
      status: 200,
      body: { trip: aTrip({ id: 't3', myRole: options.role ?? 'owner' }) },
    },
    'GET /api/trips/t3/plans': options.listRoute ?? plansReply(...plans),
    'GET /api/trips/t3/forecast': options.forecast ?? { status: 200, body: { days: FORECAST } },
    ...Object.fromEntries(plans.map((plan) => [`GET /api/plans/${plan.id}`, planReply(plan)])),
    ...options.planRoutes,
    ...options.extra,
  });
}

const dayByDay = () =>
  within(screen.getByRole('heading', { level: 2, name: 'Day by day' }).closest('section')!);

const dayOf = (heading: string) => {
  const item = screen.getByRole('heading', { level: 3, name: heading }).closest('li');
  if (!item) throw new Error(`no day ${heading}`);
  return within(item);
};

describe('Plan tab', () => {
  it('shows the plan day by day, with travel, weather and costs', async () => {
    planApi();
    renderApp('/trips/t3');
    await screen.findByRole('heading', { level: 2, name: 'Version 1: Draft' });
    expect(document.title).toBe('Plan | Jaipur with college friends | Tripwise');
    // The item buttons take focus back only after their form closes, never on arrival.
    expect(document.body).toHaveFocus();

    const day1 = dayOf('Day 1, Friday 15 Jan');
    expect(day1.getByText('Forecast: up to 24°C, 20% chance of rain.')).toBeInTheDocument();
    expect(day1.getByText('09:00–10:30')).toBeInTheDocument();
    expect(day1.getByText('Amber Fort')).toHaveTextContent('Amber Fort (आमेर का किला)');
    expect(day1.getByText('Amer, Jaipur, Rajasthan, India')).toBeInTheDocument();
    expect(day1.getByText('Outdoors')).toBeInTheDocument();
    expect(day1.getByText(/Cost per person:/)).toHaveTextContent(
      'Cost per person: ₹500 (estimate)',
    );
    expect(day1.getByText('Notes: Tickets at the gate')).toBeInTheDocument();
    expect(day1.getByText('Estimated 23 min by car, 8.4 km')).toBeInTheDocument();
    expect(day1.getByText('No cost yet')).toBeInTheDocument();

    const day2 = dayOf('Day 2, Saturday 16 Jan');
    expect(day2.getByText('Nothing planned.')).toBeInTheDocument();
    expect(
      day2.getByText('No forecast yet: forecasts currently reach 15 Jan.'),
    ).toBeInTheDocument();

    const day3 = dayOf('Day 3, Sunday 17 Jan');
    expect(day3.getByText('Weather unavailable right now.')).toBeInTheDocument();
    expect(
      day3.getByText(
        'Straight-line guess: 15 min on foot, 1.1 km (the routing service was unavailable)',
      ),
    ).toBeInTheDocument();
    expect(day3.getByText('No travel time between these.')).toBeInTheDocument();

    // Open-Meteo's credit sits with the weather it supplied (P3), not only in the footer.
    expect(
      dayByDay().getByRole('link', { name: 'Weather data by Open-Meteo.com' }),
    ).toHaveAttribute('href', 'https://open-meteo.com/');
  });

  it('shows the plan without weather when the forecast cannot be read', async () => {
    planApi({ forecast: apiError(500, 'INTERNAL', 'Something went wrong.') });
    renderApp('/trips/t3');
    await screen.findByText('Amber Fort');
    expect(screen.queryByText(/Forecast:/)).not.toBeInTheDocument();
    expect(
      dayByDay().queryByRole('link', { name: 'Weather data by Open-Meteo.com' }),
    ).not.toBeInTheDocument();
  });

  it('credits Open-Meteo only when a day shows its forecast values', async () => {
    planApi({
      forecast: {
        status: 200,
        body: { days: FORECAST.filter((day) => day.status !== 'available') },
      },
    });
    renderApp('/trips/t3');
    await screen.findByText('Weather unavailable right now.');
    expect(
      dayByDay().queryByRole('link', { name: 'Weather data by Open-Meteo.com' }),
    ).not.toBeInTheDocument();
  });

  it('lists the checks and marks the items and days they are about', async () => {
    const plan = aPlan({
      ...PLAN,
      validation: {
        ...PLAN.validation,
        errors: [
          {
            rule: 'time_overlap',
            message: 'Day 1: items 1 and 2 overlap in time.',
            dayNo: 1,
            itemIds: ['i1', 'i2'],
          },
          {
            rule: 'day_too_long',
            message: "Day 1 has 9 h of activities and travel; the group's limit is 6 h.",
            dayNo: 1,
            itemIds: ['i1', 'i2'],
          },
        ],
        warnings: [
          {
            rule: 'unknown_cost',
            message: '3 items have no cost yet, so the total per person is a lower bound.',
            itemIds: ['i2', 'i3', 'i4'],
          },
        ],
      },
    });
    planApi({ plans: [plan] });
    renderApp('/trips/t3');

    const checks = within(
      (await screen.findByRole('heading', { level: 2, name: 'Checks' })).closest('section')!,
    );
    expect(checks.getByText('2 errors, 1 warning.')).toBeInTheDocument();
    expect(
      within(checks.getByRole('heading', { name: 'Errors' }).parentElement!)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Day 1: items 1 and 2 overlap in time.',
      "Day 1 has 9 h of activities and travel; the group's limit is 6 h.",
    ]);
    expect(
      checks.getByText('3 items have no cost yet, so the total per person is a lower bound.'),
    ).toBeInTheDocument();
    expect(checks.getByText(/^Checked 14 Dec, 2:00 am/)).toBeInTheDocument();

    const day1 = dayOf('Day 1, Friday 15 Jan');
    expect(day1.getAllByText('Error: Overlaps another item')).toHaveLength(2);
    expect(
      day1.getByText("Error: Day 1 has 9 h of activities and travel; the group's limit is 6 h."),
    ).toBeInTheDocument();
  });

  it('shows the cost per person against the lowest budget, as estimates', async () => {
    const totals = (changes: Partial<PlanTotals>) =>
      aPlan({
        ...PLAN,
        validation: { ...PLAN.validation, totals: { ...PLAN.validation.totals, ...changes } },
      });
    planApi({
      plans: [
        totals({
          categoriesPerPerson: '13500.00',
          knownItemCostsPerPerson: '500.00',
          totalPerPerson: '14000.00',
          isLowerBound: true,
          lowestMemberBudget: '25000.00',
          withinBudget: true,
        }),
      ],
    });
    renderApp('/trips/t3');
    const cost = within(
      (await screen.findByRole('heading', { level: 2, name: 'Cost per person' })).closest(
        'section',
      )!,
    );
    const pairs = cost
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
    expect(pairs).toEqual([
      ['Daily spending for 3 days', '₹13,500'],
      ['Costs entered for items', '₹500'],
      ['Total (at least)', '₹14,000'],
      ['Lowest budget in the group', '₹25,000'],
    ]);
    expect(
      cost.getByText(
        'Within the lowest budget in the group. Some items have no cost yet, so the total may be higher.',
      ),
    ).toBeInTheDocument();
    expect(cost.getByText(/Every cost is an estimate entered by the group/)).toBeInTheDocument();
  });

  it('says when the plan is over the lowest budget, or when nobody has one', async () => {
    const over = aPlan({
      ...PLAN,
      validation: {
        ...PLAN.validation,
        totals: { ...PLAN.validation.totals, withinBudget: false, lowestMemberBudget: '12000.00' },
      },
    });
    const none = aPlan({
      ...PLAN,
      id: 'p2',
      versionNo: 2,
      validation: {
        ...PLAN.validation,
        totals: { ...PLAN.validation.totals, withinBudget: null, lowestMemberBudget: null },
      },
    });
    const { user } = (planApi({ plans: [none, over] }), renderApp('/trips/t3'));
    expect(
      await screen.findByText('Not checked: no one has entered a budget yet.'),
    ).toBeInTheDocument();
    expect(screen.getByText('None yet')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Version' }), '1');
    expect(await screen.findByText('Over the lowest budget in the group.')).toBeInTheDocument();
  });

  it('offers the assistant to editors when there is no plan yet', async () => {
    planApi({ role: 'editor', plans: [] });
    renderApp('/trips/t3');
    expect(await screen.findByRole('heading', { name: 'No plan yet' })).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Ask the assistant for a draft plan' }),
    ).toHaveAttribute('href', '/trips/t3/assistant');
  });

  it('tells viewers who can ask for a plan', async () => {
    planApi({ role: 'viewer', plans: [] });
    renderApp('/trips/t3');
    expect(
      await screen.findByText('The trip owner or an editor can ask the assistant to draft one.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Ask the assistant/ })).not.toBeInTheDocument();
  });

  it('offers to try again when the plan list or a version cannot load', async () => {
    let listCalls = 0;
    let planCalls = 0;
    planApi({
      listRoute: () =>
        ++listCalls === 1 ? apiError(500, 'INTERNAL', 'Something went wrong.') : plansReply(PLAN),
      planRoutes: {
        'GET /api/plans/p1': () =>
          ++planCalls === 1 ? apiError(500, 'INTERNAL', 'Something went wrong.') : planReply(PLAN),
      },
    });
    const { user } = renderApp('/trips/t3');
    expect(
      await screen.findByRole('heading', { name: "Couldn't load the plan" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { name: "Couldn't load version 1" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Amber Fort')).toBeInTheDocument();
  });
});

describe('Plan versions', () => {
  const v1 = aPlan({ ...PLAN, id: 'p1', versionNo: 1, status: 'superseded' });
  const v2 = aPlan({ ...PLAN, id: 'p2', versionNo: 2, status: 'accepted' });
  const v3 = aPlan({
    ...PLAN,
    id: 'p3',
    versionNo: 3,
    validation: {
      ...PLAN.validation,
      errors: [{ rule: 'over_budget', message: 'Over budget.' }],
    },
  });

  it('opens on the accepted plan and switches versions through the address', async () => {
    planApi({ plans: [v3, v2, v1] });
    const { user } = renderApp('/trips/t3');
    await screen.findByRole('heading', { level: 2, name: 'Version 2: Accepted' });
    const choice = screen.getByRole('combobox', { name: 'Version' });
    expect(
      within(choice)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'Version 3: draft, 1 error',
      'Version 2: accepted, no errors',
      'Version 1: replaced, no errors',
    ]);
    expect(choice).toHaveValue('2');

    await user.selectOptions(choice, '3');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Version 3: Draft' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/trips/t3?version=3');

    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Version 2: Accepted' }),
    ).toBeInTheDocument();
  });

  it('shows a replaced version read-only', async () => {
    planApi({ plans: [v3, v2, v1] });
    renderApp('/trips/t3?version=1');
    await screen.findByRole('heading', { level: 2, name: 'Version 1: Replaced' });
    expect(
      screen.getByText(
        'A later version was accepted. This one is kept for reference and cannot change.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cost or notes/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept/ })).not.toBeInTheDocument();
  });

  it('opens on the newest version when none is accepted, and on it for a version that does not exist', async () => {
    planApi({ plans: [v3, aPlan({ ...PLAN, id: 'p1', versionNo: 1 })] });
    renderApp('/trips/t3?version=7');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Version 3: Draft' }),
    ).toBeInTheDocument();
  });

  it('has no version choice when there is only one version', async () => {
    planApi();
    renderApp('/trips/t3');
    await screen.findByRole('heading', { level: 2, name: 'Version 1: Draft' });
    expect(screen.queryByRole('combobox', { name: 'Version' })).not.toBeInTheDocument();
  });

  it('move to a new draft, then to a version accepted elsewhere, as they happen', async () => {
    const v2Draft = aPlan({ ...PLAN, id: 'p2', versionNo: 2 });
    let plans = [PLAN];
    let v1 = PLAN;
    const api = planApi({
      listRoute: () => plansReply(...plans),
      planRoutes: {
        'GET /api/plans/p1': () => planReply(v1),
        'GET /api/plans/p2': planReply(v2Draft),
      },
    });
    renderApp('/trips/t3');
    await screen.findByRole('heading', { level: 2, name: 'Version 1: Draft' });
    const stream = FakeEventSource.latest();

    // No version is in the address, so the tab follows the newest draft.
    plans = [v2Draft, PLAN];
    act(() => stream.emit('plan.created', { planId: 'p2', versionNo: 2, runId: 'run-1' }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Version 2: Draft' }),
    ).toBeInTheDocument();
    // Version 1 did not change, so it is not read again.
    expect(api.sent('GET /api/plans/p1')).toHaveLength(1);

    // Someone else accepts version 1: the tab moves to the group's plan, read afresh.
    v1 = aPlan({ ...PLAN, status: 'accepted' });
    plans = [v2Draft, v1];
    act(() => stream.emit('plan.accepted', { planId: 'p1', versionNo: 1 }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Version 1: Accepted' }),
    ).toBeInTheDocument();
    expect(api.sent('GET /api/plans/p1')).toHaveLength(2);
  });
});

describe('Accepting a plan', () => {
  const accepted = aPlan({ ...PLAN, status: 'accepted' });

  it('lets the owner accept a version with no errors', async () => {
    const answer = deferred();
    const api = planApi({
      listRoute: (() => {
        let calls = 0;
        return () => (++calls === 1 ? plansReply(PLAN) : plansReply(accepted));
      })(),
      extra: { 'POST /api/plans/p1/accept': answer.route },
    });
    const { user } = renderApp('/trips/t3');
    await user.click(await screen.findByRole('button', { name: 'Accept version 1' }));
    expect(screen.getByRole('button', { name: 'Accepting…' })).toBeDisabled();
    expect(api.sent('POST /api/plans/p1/accept')[0]?.headers['x-tripwise-csrf']).toBe('1');

    answer.release(planReply(accepted));
    expect(
      await screen.findByText("Accepted. Version 1 is now the group's plan."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Version 1: Accepted' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept version/ })).not.toBeInTheDocument();
    await waitFor(() => expect(api.sent('GET /api/trips/t3/plans')).toHaveLength(2));
    // The answer is the accepted plan, so it is not read again.
    expect(api.sent('GET /api/plans/p1')).toHaveLength(1);
  });

  it('says it replaces the accepted plan', async () => {
    const v2 = aPlan({ ...PLAN, id: 'p2', versionNo: 2 });
    planApi({ plans: [v2, accepted] });
    renderApp('/trips/t3?version=2');
    expect(
      await screen.findByText(
        "Accepting checks the plan again with today's budgets and forecast. It replaces the plan accepted now.",
      ),
    ).toBeInTheDocument();
  });

  it('asks for the errors to be fixed first', async () => {
    const withErrors = aPlan({
      ...PLAN,
      validation: {
        ...PLAN.validation,
        errors: [{ rule: 'over_budget', message: 'Over budget.' }],
      },
    });
    planApi({ plans: [withErrors] });
    renderApp('/trips/t3');
    expect(
      await screen.findByText(
        'Fix the 1 error below before accepting this version: ask the assistant for a new version, or change item costs.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Accept/ })).not.toBeInTheDocument();
  });

  it('shows the errors found when checking again refused the plan', async () => {
    const recheck = aPlan({
      ...PLAN,
      validation: {
        ...PLAN.validation,
        errors: [{ rule: 'over_budget', message: 'The cost per person is now over budget.' }],
      },
    });
    let planCalls = 0;
    const api = planApi({
      planRoutes: { 'GET /api/plans/p1': () => planReply(++planCalls === 1 ? PLAN : recheck) },
      extra: {
        'POST /api/plans/p1/accept': apiError(
          409,
          'PLAN_HAS_ERRORS',
          'A plan with validation errors cannot be accepted.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3');
    await user.click(await screen.findByRole('button', { name: 'Accept version 1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Not accepted: checking again found errors. They are listed below.',
    );
    expect(await screen.findByText('The cost per person is now over budget.')).toBeInTheDocument();
    expect(api.sent('GET /api/plans/p1')).toHaveLength(2);
    await waitFor(() => expect(api.sent('GET /api/trips/t3/plans')).toHaveLength(2));
  });

  it('keeps a refusal with the version it was for', async () => {
    const v2 = aPlan({ ...PLAN, id: 'p2', versionNo: 2 });
    planApi({
      plans: [v2, PLAN],
      extra: {
        'POST /api/plans/p2/accept': apiError(
          409,
          'PLAN_NOT_ACCEPTABLE',
          'This plan version has been replaced and can no longer be accepted.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3');
    await user.click(await screen.findByRole('button', { name: 'Accept version 2' }));
    await screen.findByRole('alert');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Version' }), '1');
    await screen.findByRole('button', { name: 'Accept version 1' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows any other refusal in the server’s words', async () => {
    planApi({
      extra: {
        'POST /api/plans/p1/accept': apiError(
          409,
          'PLAN_NOT_ACCEPTABLE',
          'This plan version has been replaced and can no longer be accepted.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3');
    await user.click(await screen.findByRole('button', { name: 'Accept version 1' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This plan version has been replaced and can no longer be accepted.',
    );
  });

  it('is for the owner only', async () => {
    planApi({ role: 'editor' });
    renderApp('/trips/t3');
    await screen.findByRole('heading', { level: 2, name: 'Version 1: Draft' });
    expect(screen.queryByRole('button', { name: /Accept/ })).not.toBeInTheDocument();
  });
});

describe('Item costs and notes', () => {
  it('let an editor set an estimated cost and notes', async () => {
    const changed = aPlan({
      ...PLAN,
      days: [
        {
          ...PLAN.days[0]!,
          items: [AMBER, { ...HAWA, costPerPerson: '1200.00', notes: 'Book ahead' }],
        },
        PLAN.days[1]!,
      ],
    });
    const api = planApi({
      role: 'editor',
      extra: { 'PATCH /api/plan-items/i2': planReply(changed) },
    });
    const { user } = renderApp('/trips/t3');
    const day1 = within(
      (await screen.findByRole('heading', { level: 3, name: 'Day 1, Friday 15 Jan' })).closest(
        'li',
      )!,
    );
    await user.click(day1.getByRole('button', { name: 'Add a cost or notes' }));
    const form = within(screen.getByRole('form', { name: 'Cost and notes for Hawa Mahal' }));
    await user.type(form.getByRole('textbox', { name: 'Cost per person (INR)' }), '1,200');
    await user.type(form.getByRole('textbox', { name: 'Notes' }), ' Book ahead ');
    await user.click(form.getByRole('button', { name: 'Save' }));

    const [sent] = api.sent('PATCH /api/plan-items/i2');
    expect(sent?.body).toEqual({ costPerPerson: '1200', notes: 'Book ahead' });
    expect(sent?.headers['x-tripwise-csrf']).toBe('1');
    expect(await day1.findByText('Saved.')).toBeInTheDocument();
    const toggle = day1.getAllByRole('button', { name: 'Change the cost or notes' })[1];
    expect(toggle).toHaveFocus();
    expect(day1.getByText('Notes: Book ahead')).toBeInTheDocument();
    expect(day1.getAllByText(/Cost per person:/)[1]).toHaveTextContent(
      'Cost per person: ₹1,200 (estimate)',
    );
    await waitFor(() => expect(api.sent('GET /api/trips/t3/plans')).toHaveLength(2));
  });

  it('start from the item as it is, and clear a cost left empty', async () => {
    const api = planApi({ extra: { 'PATCH /api/plan-items/i1': planReply(PLAN) } });
    const { user } = renderApp('/trips/t3');
    await user.click(
      (await screen.findAllByRole('button', { name: 'Change the cost or notes' }))[0]!,
    );
    const cost = screen.getByRole('textbox', { name: 'Cost per person (INR)' });
    expect(cost).toHaveValue('500');
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveValue('Tickets at the gate');
    await user.clear(cost);
    await user.clear(screen.getByRole('textbox', { name: 'Notes' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.sent('PATCH /api/plan-items/i1')[0]?.body).toEqual({
        costPerPerson: null,
        notes: null,
      }),
    );
  });

  it('check the amount before sending, and cancel back to the button', async () => {
    const api = planApi();
    const { user } = renderApp('/trips/t3');
    await user.click((await screen.findAllByRole('button', { name: 'Add a cost or notes' }))[0]!);
    const cost = screen.getByRole('textbox', { name: 'Cost per person (INR)' });
    await user.type(cost, 'about 300');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      screen.getByText('Error: Enter an amount in numbers, such as 15000 or 15000.50.'),
    ).toBeInTheDocument();
    expect(cost).toHaveFocus();
    expect(api.sent('PATCH /api/plan-items/i2')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('textbox', { name: 'Cost per person (INR)' }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add a cost or notes' })[0]).toHaveFocus();
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it("show the server's answer on a field or for the form", async () => {
    let calls = 0;
    planApi({
      extra: {
        'PATCH /api/plan-items/i2': () =>
          ++calls === 1
            ? apiError(400, 'VALIDATION_ERROR', 'Check the request.', [
                { path: 'notes', message: 'Must not contain control characters.' },
              ])
            : apiError(
                409,
                'PLAN_READ_ONLY',
                'This plan version has been replaced by a newer accepted plan and can no longer be edited.',
              ),
      },
    });
    const { user } = renderApp('/trips/t3');
    await user.click((await screen.findAllByRole('button', { name: 'Add a cost or notes' }))[0]!);
    await user.type(screen.getByRole('textbox', { name: 'Notes' }), 'Book ahead');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Error: Must not contain control characters.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This plan version has been replaced by a newer accepted plan and can no longer be edited.',
    );
  });

  it('are not editable by viewers', async () => {
    planApi({ role: 'viewer' });
    renderApp('/trips/t3');
    await screen.findByText('Amber Fort');
    expect(screen.queryByRole('button', { name: /cost or notes/ })).not.toBeInTheDocument();
  });
});
