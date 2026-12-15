import { act, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MemberRole, Trip } from '../../api/trips.ts';
import {
  aPlan,
  aPlanSummary,
  apiError,
  aRun,
  aTrip,
  fakeApi,
  NO_REPLAN,
  signedIn,
  type Route,
} from '../../test/fakeApi.ts';
import { FakeEventSource } from '../../test/fakeEventSource.ts';
import { renderApp } from '../../test/renderApp.tsx';

/*
 * The re-plan notice on the Plan tab (D76, D78, D80): the server says whether the accepted
 * plan needs a re-plan and why; owners and editors can ask the assistant for one.
 */

const ACCEPTED = aPlan({ id: 'p1', status: 'accepted' });
const FLAGGED: Trip['replan'] = {
  needed: true,
  acceptedVersionNo: 1,
  planErrors: 2,
  weatherAlerts: 1,
};

const tripReply = (replan: Trip['replan'], role: MemberRole = 'owner') => ({
  status: 200,
  body: { trip: aTrip({ id: 't3', myRole: role, replan }) },
});

function planApi(options: { trip: Route; extra?: Record<string, Route> }) {
  return fakeApi({
    'GET /api/auth/me': signedIn,
    'GET /api/trips/t3': options.trip,
    'GET /api/trips/t3/plans': { status: 200, body: { plans: [aPlanSummary(ACCEPTED)] } },
    'GET /api/plans/p1': { status: 200, body: { plan: ACCEPTED } },
    'GET /api/trips/t3/forecast': { status: 200, body: { days: [] } },
    ...options.extra,
  });
}

/** A route that answers with each reply in turn, then keeps giving the last. */
function inTurn(...replies: Route[]): Route {
  let calls = 0;
  return (request) => {
    const route = replies[Math.min(calls, replies.length - 1)];
    calls += 1;
    if (route === undefined) throw new Error('inTurn needs a reply');
    return typeof route === 'function' ? route(request) : route;
  };
}

const NOTICE = 'The accepted plan needs a re-plan';

describe('The re-plan notice', () => {
  it('is not there while the accepted plan needs nothing', async () => {
    planApi({ trip: tripReply({ ...NO_REPLAN, acceptedVersionNo: 1 }) });
    renderApp('/trips/t3');
    await screen.findByRole('heading', { name: 'Version 1: Accepted' });
    expect(screen.queryByRole('heading', { name: NOTICE })).not.toBeInTheDocument();
  });

  it('says why: errors since the trip changed, and rain on outdoor items', async () => {
    planApi({ trip: tripReply(FLAGGED) });
    renderApp('/trips/t3');

    const notice = await screen.findByRole('region', { name: NOTICE });
    expect(notice).toHaveTextContent('After a change to the trip, version 1 has 2 errors.');
    expect(notice).toHaveTextContent(
      'The forecast now gives a high chance of rain during 1 outdoor item of version 1.',
    );
    expect(screen.getByRole('link', { name: 'See version 1' })).toHaveAttribute(
      'href',
      '/trips/t3?version=1',
    );
  });

  it('lets an editor ask the assistant to re-plan, and points to the run', async () => {
    const api = planApi({
      trip: tripReply(FLAGGED, 'editor'),
      extra: {
        'POST /api/trips/t3/agent/runs': {
          status: 202,
          body: { run: aRun({ id: 'run-9', status: 'running', trigger: 'constraint_change' }) },
        },
        'GET /api/trips/t3/messages': { status: 200, body: { messages: [] } },
      },
    });
    const { user } = renderApp('/trips/t3');

    await user.click(await screen.findByRole('button', { name: 'Ask the assistant to re-plan' }));

    expect(await screen.findByRole('heading', { name: 'Re-planning' })).toBeInTheDocument();
    expect(api.sent('POST /api/trips/t3/agent/runs')[0]?.body).toEqual({ replan: true });
    expect(screen.getByRole('link', { name: 'Follow it on the Assistant tab' })).toHaveAttribute(
      'href',
      '/trips/t3/assistant',
    );
    expect(
      screen.queryByRole('button', { name: 'Ask the assistant to re-plan' }),
    ).not.toBeInTheDocument();
  });

  it('tells a viewer who can ask, with no button', async () => {
    planApi({ trip: tripReply(FLAGGED, 'viewer') });
    renderApp('/trips/t3');
    expect(
      await screen.findByText('The trip owner or an editor can ask the assistant to re-plan.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /re-plan/ })).not.toBeInTheDocument();
  });

  it("shows the server's reason when the assistant cannot start", async () => {
    planApi({
      trip: tripReply(FLAGGED),
      extra: {
        'POST /api/trips/t3/agent/runs': apiError(
          429,
          'AGENT_DAILY_LIMIT',
          "The app has used today's assistant runs. Please try again tomorrow.",
        ),
      },
    });
    const { user } = renderApp('/trips/t3');

    await user.click(await screen.findByRole('button', { name: 'Ask the assistant to re-plan' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "The app has used today's assistant runs. Please try again tomorrow.",
    );
  });

  it('goes away when the plan no longer needs it by the time the button is pressed', async () => {
    const api = planApi({
      trip: inTurn(tripReply(FLAGGED), tripReply({ ...NO_REPLAN, acceptedVersionNo: 1 })),
      extra: {
        'POST /api/trips/t3/agent/runs': apiError(
          409,
          'REPLAN_NOT_NEEDED',
          'The accepted plan has no errors and no weather alerts, so there is nothing to re-plan.',
        ),
      },
    });
    const { user } = renderApp('/trips/t3');

    await user.click(await screen.findByRole('button', { name: 'Ask the assistant to re-plan' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: NOTICE })).not.toBeInTheDocument(),
    );
    expect(api.sent('GET /api/trips/t3')).toHaveLength(2);
  });

  it('appears live when the plans were checked again, or a weather alert opened', async () => {
    for (const event of ['plans.revalidated', 'alert.created'] as const) {
      const api = planApi({
        trip: inTurn(tripReply({ ...NO_REPLAN, acceptedVersionNo: 1 }), tripReply(FLAGGED)),
      });
      const { unmount } = renderApp('/trips/t3');
      await screen.findByRole('heading', { name: 'Version 1: Accepted' });
      act(() => FakeEventSource.latest().open());

      act(() => FakeEventSource.latest().emit(event, { planIds: ['p1'], alertId: 'a1' }));

      expect(await screen.findByRole('heading', { name: NOTICE })).toBeInTheDocument();
      // The plans were read again too: their reports changed.
      expect(api.sent('GET /api/trips/t3/plans')).toHaveLength(2);
      unmount();
    }
  });

  it('goes away live when the alert is resolved, or a new version is accepted', async () => {
    for (const event of ['alert.resolved', 'plan.accepted'] as const) {
      planApi({
        trip: inTurn(tripReply(FLAGGED), tripReply({ ...NO_REPLAN, acceptedVersionNo: 2 })),
      });
      const { unmount } = renderApp('/trips/t3');
      await screen.findByRole('heading', { name: NOTICE });
      act(() => FakeEventSource.latest().open());

      act(() => FakeEventSource.latest().emit(event, { planId: 'p2', alertId: 'a1' }));

      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: NOTICE })).not.toBeInTheDocument(),
      );
      unmount();
    }
  });
});
