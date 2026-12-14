import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { aTrip, apiError, fakeApi, signedIn } from '../test/fakeApi.ts';
import { renderApp } from '../test/renderApp.tsx';

/** Pretend today is 16 January 2027, local time. Timers stay real for the UI. */
function today16January() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 0, 16, 12, 0));
}

describe('TripsPage', () => {
  it('splits trips into coming up (soonest first) and past (latest first)', async () => {
    today16January();
    fakeApi({
      'GET /api/auth/me': signedIn,
      // The API lists trips by first day.
      'GET /api/trips': {
        status: 200,
        body: {
          trips: [
            aTrip({ id: 't1', title: 'Rishikesh', startDate: '2026-10-02', endDate: '2026-10-04' }),
            aTrip({ id: 't2', title: 'Mussoorie', startDate: '2026-11-20', endDate: '2026-11-21' }),
            aTrip({ id: 't3', title: 'Jaipur', startDate: '2027-01-15', endDate: '2027-01-17' }),
            aTrip({ id: 't4', title: 'Goa', startDate: '2027-05-20', endDate: '2027-05-24' }),
          ],
        },
      },
    });
    renderApp('/');

    const comingUp = await screen.findByRole('region', { name: 'Coming up' });
    // A trip under way (Jaipur ends tomorrow) is still coming up.
    expect(titles(comingUp)).toEqual(['Jaipur', 'Goa']);
    expect(titles(screen.getByRole('region', { name: 'Past' }))).toEqual([
      'Mussoorie',
      'Rishikesh',
    ]);
  });

  it('shows where, when and how long, and links to the trip', async () => {
    today16January();
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips': {
        status: 200,
        body: { trips: [aTrip({ id: 't3', myRole: 'editor' })] },
      },
    });
    renderApp('/');

    const link = await screen.findByRole('link', { name: 'Jaipur with college friends' });
    expect(link).toHaveAttribute('href', '/trips/t3');
    const row = link.closest('li');
    expect(row).toHaveTextContent('Jaipur');
    expect(row).toHaveTextContent('15–17 Jan 2027, 3 days');
    expect(row).toHaveTextContent('Joined as editor');
  });

  it("does not repeat the role on the person's own trips", async () => {
    today16January();
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips': { status: 200, body: { trips: [aTrip({ id: 't3' })] } },
    });
    renderApp('/');
    await screen.findByRole('link', { name: 'Jaipur with college friends' });
    expect(screen.queryByText(/Joined as/)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Past' })).not.toBeInTheDocument();
  });

  it('invites someone with no trips to plan one', async () => {
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips': { status: 200, body: { trips: [] } },
    });
    renderApp('/');
    expect(
      await screen.findByText(
        'You have no trips yet. Plan one, then invite your group with a link.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Plan a new trip' })).toHaveAttribute(
      'href',
      '/trips/new',
    );
  });

  it('says it is loading, then offers to try again when loading fails', async () => {
    let calls = 0;
    fakeApi({
      'GET /api/auth/me': signedIn,
      'GET /api/trips': () =>
        ++calls === 1
          ? apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')
          : { status: 200, body: { trips: [] } },
    });
    const { user } = renderApp('/');
    expect(await screen.findByText('Loading your trips…')).toBeInTheDocument();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { level: 2 })).toHaveTextContent(
      "Couldn't load your trips",
    );
    expect(alert).toHaveTextContent('Something went wrong.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/You have no trips yet/)).toBeInTheDocument();
  });
});

function titles(region: HTMLElement): string[] {
  return within(region)
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);
}
