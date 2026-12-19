import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Member } from '../../api/group.ts';
import type { Trip } from '../../api/trips.ts';
import {
  ALEX,
  aMember,
  apiError,
  aTrip,
  emptyPlanTab,
  fakeApi,
  NO_CATEGORY_BUDGETS,
  signedIn,
  type Route,
} from '../../test/fakeApi.ts';
import { renderApp } from '../../test/renderApp.tsx';

const ME = aMember({
  userId: ALEX.id,
  displayName: ALEX.displayName,
  role: 'owner',
  hasBudget: true,
  budgetPerPerson: '15000.00',
  interests: ['history', 'food'],
  pace: 'relaxed',
});
const PRIYA = aMember({
  userId: 'user-2',
  displayName: 'Priya Sharma',
  role: 'editor',
  // Priya entered an amount; the API sends only that she did (D92).
  hasBudget: true,
  budgetPerPerson: null,
  pace: 'packed',
  interests: ['nightlife'],
});
const SAM = aMember({ userId: 'user-3', displayName: 'Sam Lee' });

function groupApi(
  options: {
    trip?: Partial<Trip>;
    members?: Member[];
    budgets?: Route;
    extra?: Record<string, Route>;
  } = {},
) {
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips/t3': {
      status: 200,
      body: { trip: aTrip({ id: 't3', myRole: 'owner', ...options.trip }) },
    },
    'GET /api/trips/t3/members': {
      status: 200,
      body: { members: options.members ?? [ME, PRIYA, SAM] },
    },
    'GET /api/trips/t3/category-budgets': options.budgets ?? {
      status: 200,
      body: { budgets: NO_CATEGORY_BUDGETS },
    },
    ...emptyPlanTab('t3'),
    ...options.extra,
  });
}

describe('trip tabs', () => {
  it('give each tab its own address and mark the open one', async () => {
    groupApi();
    renderApp('/trips/t3/group');
    const tabs = await screen.findByRole('navigation', { name: 'Trip' });
    const plan = within(tabs).getByRole('link', { name: 'Plan' });
    expect(plan).toHaveAttribute('href', '/trips/t3');
    expect(plan).not.toHaveAttribute('aria-current');
    expect(within(tabs).getByRole('link', { name: 'Group' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('link', { name: 'Assistant' })).toHaveAttribute(
      'href',
      '/trips/t3/assistant',
    );
    await waitFor(() =>
      expect(document.title).toBe('Group | Jaipur with college friends | Tripwise'),
    );
  });
});

describe('GroupTab members', () => {
  it("shows everyone's pace and interests, but only the person's own budget amount", async () => {
    groupApi();
    renderApp('/trips/t3/group');
    const list = within(await screen.findByRole('region', { name: 'Members' }));
    const rows = await list.findAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Alex Rivera (you) OwnerPace: RelaxedInterests: History, FoodBudget: ₹15,000',
      'Priya Sharma EditorPace: PackedInterests: NightlifeBudget: Entered',
      'Sam Lee ViewerPace: NormalInterests: None chosen yetBudget: Not entered yet',
    ]);
    expect(screen.queryByText(/22,000/)).not.toBeInTheDocument();
  });

  it('offers to try again when the members cannot load', async () => {
    let calls = 0;
    groupApi({
      extra: {
        'GET /api/trips/t3/members': () =>
          ++calls === 1
            ? apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')
            : { status: 200, body: { members: [ME] } },
      },
    });
    const { user } = renderApp('/trips/t3/group');
    const members = await screen.findByRole('region', { name: 'Members' });
    await within(members).findByText("Couldn't load the members");
    await user.click(within(members).getByRole('button', { name: 'Try again' }));
    expect(await within(members).findByText('Alex Rivera (you)')).toBeInTheDocument();
  });
});

describe('GroupTab preferences', () => {
  it('starts from what the person saved, and saves the changes', async () => {
    const api = groupApi({
      extra: {
        'PATCH /api/trips/t3/members/me': (request) => ({
          status: 200,
          body: {
            member: {
              ...ME,
              ...(request.body as object),
              budgetPerPerson: '150000.00',
            },
          },
        }),
      },
    });
    const { user } = renderApp('/trips/t3/group');
    const budget = await screen.findByLabelText('Your budget for the whole trip (INR)');
    expect(budget).toHaveValue('15000');
    expect(screen.getByRole('radio', { name: /Relaxed/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'History' })).toBeChecked();

    await user.clear(budget);
    await user.type(budget, '1,50,000');
    await user.click(screen.getByRole('radio', { name: /Packed/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Architecture' }));
    await user.click(screen.getByRole('checkbox', { name: 'History' }));
    await user.click(screen.getByRole('checkbox', { name: 'Nature' }));
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(api.sent('PATCH /api/trips/t3/members/me')[0]?.body).toEqual({
      budgetPerPerson: '150000',
      pace: 'packed',
      // In the list's order, whatever order they were ticked in.
      interests: ['food', 'nature', 'architecture'],
    });
    // The members list shows the saved answer.
    const myRow = within(screen.getByRole('region', { name: 'Members' }))
      .getByText('Alex Rivera (you)')
      .closest('li');
    expect(myRow).toHaveTextContent('Pace: Packed');
    expect(myRow).toHaveTextContent('Interests: Food, Nature, Architecture');
    expect(myRow).toHaveTextContent('Budget: ₹1,50,000');
    // A new budget or pace can change whether the plan needs a re-plan (D78), so the trip,
    // which carries that flag, is read again.
    await waitFor(() => expect(api.sent('GET /api/trips/t3')).toHaveLength(2));
  });

  it('clears the budget when the field is emptied', async () => {
    const api = groupApi({
      extra: {
        'PATCH /api/trips/t3/members/me': {
          status: 200,
          body: { member: { ...ME, hasBudget: false, budgetPerPerson: null } },
        },
      },
    });
    const { user } = renderApp('/trips/t3/group');
    await user.clear(await screen.findByLabelText('Your budget for the whole trip (INR)'));
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));
    await screen.findByText('Saved.');
    expect(api.sent('PATCH /api/trips/t3/members/me')[0]?.body).toMatchObject({
      budgetPerPerson: null,
    });
  });

  it('refuses an amount that is not a number, before sending', async () => {
    const api = groupApi();
    const { user } = renderApp('/trips/t3/group');
    const budget = await screen.findByLabelText('Your budget for the whole trip (INR)');
    await user.clear(budget);
    await user.type(budget, 'about 15k');
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));

    expect(budget).toHaveFocus();
    expect(budget).toHaveAccessibleDescription(
      'Everything you can spend. The plan has to fit the lowest budget in the group. ' +
        'Error: Enter an amount in numbers, such as 15000 or 15000.50.',
    );
    expect(api.sent('PATCH /api/trips/t3/members/me')).toHaveLength(0);
  });

  it('lets a viewer set their own preferences too, but not invite or set daily spending', async () => {
    groupApi({
      trip: { myRole: 'viewer' },
      members: [
        aMember({ userId: 'owner-1', displayName: 'Priya Sharma', role: 'owner' }),
        { ...ME, role: 'viewer' },
      ],
      budgets: {
        status: 200,
        body: { budgets: { ...NO_CATEGORY_BUDGETS, stay: '2500.00', food: '800.50' } },
      },
    });
    renderApp('/trips/t3/group');
    expect(await screen.findByRole('button', { name: 'Save preferences' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Invite people' })).not.toBeInTheDocument();

    const spending = within(
      await screen.findByRole('region', { name: 'Estimated daily spending per person' }),
    );
    await spending.findByText('₹2,500');
    expect(spending.getByText('₹800.50')).toBeInTheDocument();
    expect(spending.getAllByText('Not set')).toHaveLength(2);
    expect(spending.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('GroupTab daily spending (owner)', () => {
  it('starts from the saved amounts and replaces the whole set', async () => {
    const api = groupApi({
      budgets: {
        status: 200,
        body: { budgets: { ...NO_CATEGORY_BUDGETS, stay: '2500.00', other: '300.00' } },
      },
      extra: {
        'PUT /api/trips/t3/category-budgets': {
          status: 200,
          body: {
            budgets: { stay: '2500.00', food: '800.00', local_transport: null, other: null },
          },
        },
      },
    });
    const { user } = renderApp('/trips/t3/group');
    const stay = await screen.findByLabelText('Stay (INR a day)');
    expect(stay).toHaveValue('2500');
    await user.type(screen.getByLabelText('Food (INR a day)'), '800');
    await user.clear(screen.getByLabelText('Other (INR a day)'));
    await user.click(screen.getByRole('button', { name: 'Save daily spending' }));

    const spending = within(
      screen.getByRole('region', { name: 'Estimated daily spending per person' }),
    );
    expect(await spending.findByText('Saved.')).toBeInTheDocument();
    expect(api.sent('PUT /api/trips/t3/category-budgets')[0]?.body).toEqual({
      stay: '2500',
      food: '800',
      local_transport: null,
      other: null,
    });
    await waitFor(() => expect(api.sent('GET /api/trips/t3')).toHaveLength(2));

    // Leaving the tab and coming back shows what was saved, from the cache.
    await user.click(screen.getByRole('link', { name: 'Plan' }));
    await user.click(await screen.findByRole('link', { name: 'Group' }));
    expect(await screen.findByLabelText('Food (INR a day)')).toHaveValue('800');
    expect(api.sent('GET /api/trips/t3/category-budgets')).toHaveLength(1);
  });

  it('are shown, not editable, to an editor', async () => {
    groupApi({ trip: { myRole: 'editor' }, members: [{ ...ME, role: 'editor' }] });
    renderApp('/trips/t3/group');
    const spending = within(
      await screen.findByRole('region', { name: 'Estimated daily spending per person' }),
    );
    expect(await spending.findByText('Only the trip owner can change these.')).toBeInTheDocument();
    expect(spending.queryByRole('button', { name: 'Save daily spending' })).not.toBeInTheDocument();
  });

  it('marks each field with a problem and sends nothing', async () => {
    const api = groupApi();
    const { user } = renderApp('/trips/t3/group');
    await user.type(await screen.findByLabelText('Getting around (INR a day)'), 'some');
    await user.click(screen.getByRole('button', { name: 'Save daily spending' }));
    const field = screen.getByLabelText('Getting around (INR a day)');
    expect(field).toHaveFocus();
    expect(field).toBeInvalid();
    expect(api.sent('PUT /api/trips/t3/category-budgets')).toHaveLength(0);
  });
});

describe('GroupTab invites (owner)', () => {
  const INVITE = {
    token: 'k'.repeat(43),
    url: `http://localhost:5173/join/${'k'.repeat(43)}`,
    role: 'editor',
    expiresAt: '2026-12-21T10:00:00.000Z',
    maxUses: 10,
  };

  it('creates a link for the chosen role and copies it', async () => {
    const api = groupApi({
      extra: { 'POST /api/trips/t3/invites': { status: 201, body: { invite: INVITE } } },
    });
    const { user } = renderApp('/trips/t3/group');
    const invites = within(await screen.findByRole('region', { name: 'Invite people' }));
    expect(invites.getByRole('radio', { name: /Viewer/ })).toBeChecked();
    await user.click(invites.getByRole('radio', { name: /Editor/ }));
    await user.click(invites.getByRole('button', { name: 'Create invite link' }));

    const link = await invites.findByLabelText('Invite link');
    expect(link).toHaveValue(INVITE.url);
    expect(api.sent('POST /api/trips/t3/invites')[0]?.body).toEqual({ role: 'editor' });
    // Tests run in America/Los_Angeles (vite.config.ts): 10:00 UTC is 2:00 am there.
    expect(
      invites.getByText(/Up to 10 people can join as editors until 21 Dec 2026, 2:00 am\./),
    ).toBeInTheDocument();

    await user.click(invites.getByRole('button', { name: 'Copy link' }));
    expect(await invites.findByText('Copied.')).toBeInTheDocument();
    await expect(navigator.clipboard.readText()).resolves.toBe(INVITE.url);
  });

  it('shows why a link could not be made', async () => {
    groupApi({
      extra: {
        'POST /api/trips/t3/invites': apiError(
          429,
          'RATE_LIMITED',
          'Too many requests. Please try again later.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3/group');
    const invites = within(await screen.findByRole('region', { name: 'Invite people' }));
    await user.click(invites.getByRole('button', { name: 'Create invite link' }));
    expect(await invites.findByRole('alert')).toHaveTextContent(
      'Too many requests. Please try again later.',
    );
  });
});
