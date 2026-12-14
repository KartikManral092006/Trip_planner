import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { aTrip, apiError, emptyPlanTab, fakeApi, signedIn, tripNotFound } from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

describe('TripPage', () => {
  it("shows the trip's name, destination and dates", async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips/t3': {
        status: 200,
        body: { trip: aTrip({ id: 't3', myRole: 'viewer' }) },
      },
      ...emptyPlanTab('t3'),
    });
    renderApp('/trips/t3');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Jaipur with college friends' }),
    ).toBeInTheDocument();
    // The Plan tab opens first and names itself in the title.
    expect(document.title).toBe('Plan | Jaipur with college friends | Tripwise');
    expect(screen.getByText('15–17 Jan 2027, 3 days')).toBeInTheDocument();
    expect(screen.getByText('Joined as viewer')).toBeInTheDocument();
  });

  it('says "Trip not found" for a trip that is missing or not shared with the person', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips/elsewhere': tripNotFound,
    });
    renderApp('/trips/elsewhere');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Trip not found' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to My trips' })).toHaveAttribute('href', '/');
  });

  it('offers to try again when the trip cannot load', async () => {
    let calls = 0;
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips/t3': () =>
        ++calls === 1
          ? apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')
          : { status: 200, body: { trip: aTrip({ id: 't3' }) } },
      ...emptyPlanTab('t3'),
    });
    const { user } = renderApp('/trips/t3');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the trip");
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Jaipur with college friends' }),
    ).toBeInTheDocument();
  });

  it('sends someone signed out to sign in, then back to the trip', async () => {
    fakeApi({ 'GET /api/auth/me': apiError(401, 'UNAUTHENTICATED', 'Sign in required.') });
    renderApp('/trips/t3');
    await screen.findByRole('heading', { level: 1, name: 'Sign in' });
    expect(screen.getByTestId('location')).toHaveTextContent('/login?next=%2Ftrips%2Ft3');
  });
});
