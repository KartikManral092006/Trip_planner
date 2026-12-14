import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MemberRole } from '../api/trips.ts';
import {
  ALEX,
  aMember,
  apiError,
  aTrip,
  deferred,
  emptyPlanTab,
  fakeApi,
  NO_CATEGORY_BUDGETS,
  noTrips,
  signedIn,
  tripNotFound,
  type Route,
} from '../test/fakeApi.ts';
import { FakeEventSource } from '../test/fakeEventSource.ts';
import { renderApp } from '../test/renderApp.tsx';

/*
 * Deleting a trip (its owner, on the Group tab) and deleting an account (the Account page).
 * Both are real deletions in the API (PLAN.md section 15, D47, D72).
 */

const location = () => screen.getByTestId('location').textContent;

const JAIPUR = aTrip({ id: 't3', myRole: 'owner' });
const UDAIPUR = aTrip({ id: 't4', title: 'Udaipur lakes', myRole: 'owner' });
const GOA = aTrip({ id: 't5', title: 'Goa with Priya', myRole: 'editor' });

const ME = aMember({ userId: ALEX.id, displayName: ALEX.displayName, role: 'owner' });

function tripApi(
  role: MemberRole,
  extra: Record<string, Route> = {},
  members = [
    ME,
    aMember({ userId: 'user-2', displayName: 'Priya Sharma', role: 'editor' }),
    aMember({ userId: 'user-3', displayName: 'Sam Lee' }),
  ],
) {
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips/t3': { status: 200, body: { trip: { ...JAIPUR, myRole: role } } },
    'GET /api/trips/t3/members': { status: 200, body: { members } },
    'GET /api/trips/t3/category-budgets': { status: 200, body: { budgets: NO_CATEGORY_BUDGETS } },
    ...emptyPlanTab('t3'),
    ...extra,
  });
}

describe('Deleting a trip', () => {
  it('asks first, then deletes it for everyone and says so on My trips', async () => {
    const answer = deferred();
    const api = tripApi('owner', {
      'DELETE /api/trips/t3': answer.route,
      'GET /api/trips': { status: 200, body: { trips: [UDAIPUR] } },
    });
    const { user } = renderApp('/trips/t3/group');
    await user.click(await screen.findByRole('button', { name: 'Delete this trip' }));

    const question = screen.getByText('Delete “Jaipur with college friends” for all 3 members?');
    expect(question).toHaveFocus();
    expect(api.sent('DELETE /api/trips/t3')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Delete the trip' }));
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(api.sent('DELETE /api/trips/t3')[0]?.headers['x-tripwise-csrf']).toBe('1');

    answer.release({ status: 204 });
    const notice = await screen.findByText('Deleted “Jaipur with college friends”.');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveFocus();
    expect(location()).toBe('/');
    expect(await screen.findByRole('link', { name: 'Udaipur lakes' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Jaipur with college friends' })).toBeNull();
    // Leaving the trip closed its live updates, and nothing about it was read again.
    expect(FakeEventSource.latest().readyState).toBe(FakeEventSource.CLOSED);
    expect(api.sent('GET /api/trips/t3')).toHaveLength(1);
  });

  it('drops the trip from a list already read, reads it again, and forgets the trip', async () => {
    let deleted = false;
    const reread = deferred();
    let listReads = 0;
    const api = tripApi('owner', {
      // The first read lists both trips; the next one waits until the test releases it.
      'GET /api/trips': () =>
        ++listReads === 1 ? { status: 200, body: { trips: [JAIPUR, UDAIPUR] } } : reread.route(),
      'DELETE /api/trips/t3': () => {
        deleted = true;
        return { status: 204 };
      },
      'GET /api/trips/t3': () => (deleted ? tripNotFound : { status: 200, body: { trip: JAIPUR } }),
    });
    const { user } = renderApp('/');
    await user.click(await screen.findByRole('link', { name: 'Jaipur with college friends' }));
    await user.click(await screen.findByRole('link', { name: 'Group' }));
    await user.click(await screen.findByRole('button', { name: 'Delete this trip' }));
    await user.click(screen.getByRole('button', { name: 'Delete the trip' }));

    // The cached list shows at once, without the deleted trip, while it is read again.
    await screen.findByText('Deleted “Jaipur with college friends”.');
    expect(screen.getByRole('link', { name: 'Udaipur lakes' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Jaipur with college friends' })).toBeNull();
    await waitFor(() => expect(api.sent('GET /api/trips')).toHaveLength(2));
    reread.release({ status: 200, body: { trips: [UDAIPUR] } });

    // Back reaches the trip's address: nothing cached shows the trip as if it still existed.
    await user.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Jaipur with college friends' }),
    ).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: 'Trip not found' })).toBeVisible();
  });

  it('names only the trip when its owner is its only member', async () => {
    tripApi('owner', {}, [ME]);
    const { user } = renderApp('/trips/t3/group');
    await user.click(await screen.findByRole('button', { name: 'Delete this trip' }));
    expect(screen.getByText('Delete “Jaipur with college friends”?')).toHaveFocus();
  });

  it('can be kept, returning to the button', async () => {
    const api = tripApi('owner');
    const { user } = renderApp('/trips/t3/group');
    const opener = await screen.findByRole('button', { name: 'Delete this trip' });
    // Arriving on the tab moves no focus.
    expect(document.body).toHaveFocus();
    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Keep the trip' }));
    expect(screen.getByRole('button', { name: 'Delete this trip' })).toHaveFocus();
    expect(screen.queryByText(/for all 3 members\?/)).toBeNull();
    expect(api.sent('DELETE /api/trips/t3')).toHaveLength(0);
  });

  it('shows why it could not be deleted, and stays', async () => {
    tripApi('owner', {
      'DELETE /api/trips/t3': apiError(500, 'INTERNAL', 'Something went wrong on our side.'),
    });
    const { user } = renderApp('/trips/t3/group');
    await user.click(await screen.findByRole('button', { name: 'Delete this trip' }));
    await user.click(screen.getByRole('button', { name: 'Delete the trip' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on our side.');
    expect(location()).toBe('/trips/t3/group');
    // Asking again starts clean.
    await user.click(screen.getByRole('button', { name: 'Keep the trip' }));
    await user.click(screen.getByRole('button', { name: 'Delete this trip' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is for the owner only', async () => {
    tripApi('editor');
    renderApp('/trips/t3/group');
    await screen.findByRole('heading', { name: 'Members' });
    expect(screen.queryByRole('heading', { name: 'Delete this trip' })).toBeNull();
  });
});

function accountApi(extra: Record<string, Route> = {}) {
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips': { status: 200, body: { trips: [JAIPUR, GOA, UDAIPUR] } },
    ...extra,
  });
}

describe('The Account page', () => {
  it('is linked from the header and shows who is signed in', async () => {
    fakeApi({ 'GET /api/auth/me': signedIn, 'GET /api/trips': noTrips });
    const { user } = renderApp('/');
    await screen.findByRole('heading', { name: 'My trips' });
    await user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', {
        name: 'Account',
      }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Your account' })).toBeVisible();
    expect(document.title).toBe('Your account | Tripwise');
    expect(screen.getByText(ALEX.email)).toBeInTheDocument();
    expect(screen.getByText('You own no trips.')).toBeInTheDocument();
  });

  it('lists the trips the person owns, which pass on or go with the account', async () => {
    accountApi();
    renderApp('/account');
    const owned = await screen.findByText(/You own these trips/);
    const list = within(owned.nextElementSibling as HTMLElement);
    expect(list.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/trips/t3/group',
      '/trips/t4/group',
    ]);
    expect(list.queryByRole('link', { name: 'Goa with Priya' })).toBeNull();
  });

  it('deletes the account with the password, then signs out and says so', async () => {
    const answer = deferred();
    const api = accountApi({ 'DELETE /api/auth/me': answer.route });
    const { user } = renderApp('/account');
    await user.type(await screen.findByLabelText('Password'), 'correct horse battery staple');
    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    const [sent] = api.sent('DELETE /api/auth/me');
    expect(sent?.body).toEqual({ password: 'correct horse battery staple' });
    expect(sent?.headers['x-tripwise-csrf']).toBe('1');

    answer.release({ status: 204 });
    const notice = await screen.findByText('Your account was deleted.');
    expect(notice).toHaveFocus();
    expect(location()).toBe('/login');
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Main' })).toBeNull();
  });

  it('asks for the password before sending anything', async () => {
    const api = accountApi();
    const { user } = renderApp('/account');
    await user.click(await screen.findByRole('button', { name: 'Delete my account' }));
    const password = screen.getByLabelText('Password');
    expect(password).toHaveAccessibleDescription(
      'Enter it again to confirm it is you. Error: Enter your password.',
    );
    expect(password).toHaveFocus();
    expect(api.sent('DELETE /api/auth/me')).toHaveLength(0);
  });

  it('says when the password is wrong, and shows other refusals as the API words them', async () => {
    let calls = 0;
    accountApi({
      'DELETE /api/auth/me': () =>
        ++calls === 1
          ? apiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.')
          : apiError(429, 'RATE_LIMITED', 'Too many attempts. Try again in a few minutes.'),
    });
    const { user } = renderApp('/account');
    const password = await screen.findByLabelText('Password');
    await user.type(password, 'not my password');
    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() =>
      expect(password).toHaveAccessibleDescription(
        'Enter it again to confirm it is you. Error: That password is not right.',
      ),
    );
    expect(password).toHaveFocus();
    expect(location()).toBe('/account');

    await user.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Try again in a few minutes.',
    );
  });

  it('is for signed-in people only', async () => {
    fakeApi({
      'GET /api/auth/me': {
        status: 401,
        body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
      },
    });
    renderApp('/account');
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(location()).toBe('/login?next=%2Faccount');
    expect(screen.queryByText('Your account was deleted.')).toBeNull();
  });
});
