import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  ALEX,
  aMember,
  apiError,
  aTrip,
  fakeApi,
  NO_CATEGORY_BUDGETS,
  signedIn,
  signedOut,
} from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

const TOKEN = 'k'.repeat(43);
const location = () => screen.getByTestId('location').textContent;

const PREVIEW = {
  status: 200,
  body: {
    invite: {
      trip: {
        title: 'Goa after exams',
        destinationName: 'Goa',
        startDate: '2027-05-20',
        endDate: '2027-05-24',
      },
      role: 'viewer',
      invitedBy: 'Priya Sharma',
      expiresAt: '2026-12-21T10:00:00.000Z',
    },
  },
};

describe('JoinPage', () => {
  it('shows the trip and asks someone signed out to sign in first', async () => {
    const api = fakeApi({ 'GET /api/auth/me': signedOut, [`GET /api/invites/${TOKEN}`]: PREVIEW });
    renderApp(`/join/${TOKEN}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Goa after exams' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Priya Sharma invited you to join')).toBeInTheDocument();
    expect(screen.getByText('20–24 May 2027')).toBeInTheDocument();
    expect(
      screen.getByText('As a viewer you can see the trip, set your own preferences and vote.'),
    ).toBeInTheDocument();
    const next = `next=${encodeURIComponent(`/join/${TOKEN}`)}`;
    expect(screen.getByRole('link', { name: 'Sign in to join' })).toHaveAttribute(
      'href',
      `/login?${next}`,
    );
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
      'href',
      `/register?${next}`,
    );
    // Opening the link joins nobody.
    expect(api.sent(`POST /api/invites/${TOKEN}/accept`)).toHaveLength(0);
  });

  it('brings someone back to the invite after they sign in', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'POST /api/auth/login': signedIn,
      [`GET /api/invites/${TOKEN}`]: PREVIEW,
    });
    const { user } = renderApp(`/login?next=${encodeURIComponent(`/join/${TOKEN}`)}`);
    await user.type(await screen.findByLabelText('Email'), ALEX.email);
    await user.type(screen.getByLabelText('Password'), 'blue kites over the ghats');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('button', { name: 'Join trip' })).toBeInTheDocument();
    expect(location()).toBe(`/join/${TOKEN}`);
  });

  it('joins on a click and opens the Group tab of the trip', async () => {
    const api = fakeApi({
      'GET /api/auth/me': signedIn,
      [`GET /api/invites/${TOKEN}`]: PREVIEW,
      [`POST /api/invites/${TOKEN}/accept`]: {
        status: 201,
        body: { tripId: 'goa', role: 'viewer', alreadyMember: false },
      },
      'GET /api/trips/goa': {
        status: 200,
        body: { trip: aTrip({ id: 'goa', title: 'Goa after exams', myRole: 'viewer' }) },
      },
      'GET /api/trips/goa/members': {
        status: 200,
        body: { members: [aMember({ userId: ALEX.id, displayName: ALEX.displayName })] },
      },
      'GET /api/trips/goa/category-budgets': {
        status: 200,
        body: { budgets: NO_CATEGORY_BUDGETS },
      },
    });
    const { user, queryClient } = renderApp(`/join/${TOKEN}`);
    // A copy cached before joining (say, from an earlier visit) is read again after.
    queryClient.setQueryData(['trips', 'goa'], aTrip({ id: 'goa', title: 'An outdated copy' }));
    await user.click(await screen.findByRole('button', { name: 'Join trip' }));

    await waitFor(() => expect(location()).toBe('/trips/goa/group'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Goa after exams' }),
    ).toBeInTheDocument();
    expect(api.sent(`POST /api/invites/${TOKEN}/accept`)[0]?.headers['x-tripwise-csrf']).toBe('1');
  });

  it('shows why joining failed', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      [`GET /api/invites/${TOKEN}`]: PREVIEW,
      [`POST /api/invites/${TOKEN}/accept`]: apiError(
        410,
        'INVITE_USED_UP',
        'This invite has been used the maximum number of times.',
      ),
    });
    const { user } = renderApp(`/join/${TOKEN}`);
    await user.click(await screen.findByRole('button', { name: 'Join trip' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This invite has been used the maximum number of times.',
    );
    expect(location()).toBe(`/join/${TOKEN}`);
  });

  it('says a link that matches no invite does not work', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      'GET /api/invites/broken': apiError(404, 'INVITE_NOT_FOUND', 'Invite not found.'),
    });
    renderApp('/join/broken');
    expect(
      await screen.findByRole('heading', { level: 1, name: "This invite link doesn't work" }),
    ).toBeInTheDocument();
  });

  it('says an expired invite can no longer be used', async () => {
    fakeApi({
      'GET /api/auth/me': signedOut,
      [`GET /api/invites/${TOKEN}`]: apiError(410, 'INVITE_EXPIRED', 'This invite has expired.'),
    });
    renderApp(`/join/${TOKEN}`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'This invite can no longer be used' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('This invite has expired. Ask the trip owner for a new link.'),
    ).toBeInTheDocument();
  });
});
