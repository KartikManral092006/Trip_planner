import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { messagesKey, runKey, runsKey } from '../api/agent.ts';
import { membersKey } from '../api/group.ts';
import { plansKey } from '../api/plans.ts';
import { proposalsKey } from '../api/proposals.ts';
import { tripKey } from '../api/trips.ts';

/*
 * Live updates for an open trip: one stream of server-sent events
 * (GET /api/trips/:id/events), opened by the trip page for all its tabs (PLAN.md
 * section 13). Events carry IDs only, so each one marks the matching cached data as out
 * of date and TanStack Query reads it again through the normal routes, which check
 * membership (server/src/routes/events.ts).
 */

/** "connecting" until the stream first opens or fails; "reconnecting" after any failure. */
export type LiveStatus = 'connecting' | 'open' | 'reconnecting';

export const FIRST_RETRY_MS = 1_000;
export const MAX_RETRY_MS = 30_000;

/**
 * How long to wait before reconnecting after `failures` failed tries in a row: a ceiling
 * that doubles from 1 s up to 30 s, and a random point in the upper half of it, so the
 * browsers a server restart cut off do not all come back in the same instant.
 */
export function reconnectDelayMs(failures: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** failures);
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

/** The events the server sends (TripEvent in server/src/events/bus.ts) that a page uses. */
const EVENT_TYPES = [
  'run.started',
  'run.step',
  'run.finished',
  'plan.created',
  'plan.accepted',
  'plans.revalidated',
  'member.joined',
  'proposal.created',
  'vote.cast',
  'proposal.closed',
  'alert.created',
  'alert.resolved',
] as const;
type EventType = (typeof EVENT_TYPES)[number];

/** The event's runId, or null when the data is not what the server sends. */
function runIdOf(data: string): string | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== 'object' || parsed === null || !('runId' in parsed)) return null;
    return typeof parsed.runId === 'string' ? parsed.runId : null;
  } catch {
    return null;
  }
}

function applyEvent(queryClient: QueryClient, tripId: string, type: EventType, data: string) {
  const invalidate = (queryKey: readonly unknown[]) =>
    void queryClient.invalidateQueries({ queryKey });
  // The trip alone, not everything under its key: its re-plan flag (D78).
  const invalidateTrip = () =>
    void queryClient.invalidateQueries({ queryKey: tripKey(tripId), exact: true });
  switch (type) {
    case 'run.started':
      // The request that started it is a new message with the run's ID.
      invalidate(messagesKey(tripId));
      break;
    case 'run.step': {
      const runId = runIdOf(data);
      if (runId) invalidate(runKey(tripId, runId));
      break;
    }
    case 'run.finished': {
      const runId = runIdOf(data);
      if (runId) invalidate(runKey(tripId, runId));
      // The assistant's summary, when it wrote one.
      invalidate(messagesKey(tripId));
      break;
    }
    case 'plan.created':
      // A new version for the list; the versions already read have not changed.
      void queryClient.invalidateQueries({ queryKey: plansKey(tripId), exact: true });
      break;
    case 'plan.accepted':
      // The accepted version and the one it replaced both changed status, and so did the
      // re-plan flag and any vote option that names them.
      invalidate(plansKey(tripId));
      invalidate(proposalsKey(tripId));
      invalidateTrip();
      break;
    case 'plans.revalidated':
      // A trip fact changed and the plans were checked again (D78).
      invalidate(plansKey(tripId));
      invalidateTrip();
      break;
    case 'member.joined':
      invalidate(membersKey(tripId));
      break;
    case 'proposal.created':
      // A draft put to the vote became "proposed".
      invalidate(proposalsKey(tripId));
      invalidate(plansKey(tripId));
      break;
    case 'vote.cast':
    case 'proposal.closed':
      invalidate(proposalsKey(tripId));
      break;
    case 'alert.created':
    case 'alert.resolved':
      // From the forecast job, which also checked the plans again with the new forecast (D79).
      invalidateTrip();
      invalidate(plansKey(tripId));
      break;
  }
}

/**
 * Whatever happened while no stream was open came with no event. On the first open that
 * is the moment between reading the page's data and subscribing, when a run may have moved
 * on; after a dropped connection it may be anything, so the whole trip is read again.
 */
function catchUp(queryClient: QueryClient, tripId: string, reconnected: boolean) {
  if (reconnected) {
    void queryClient.invalidateQueries({ queryKey: tripKey(tripId) });
    return;
  }
  void queryClient.invalidateQueries({ queryKey: messagesKey(tripId) });
  void queryClient.invalidateQueries({ queryKey: runsKey(tripId) });
}

/**
 * Keeps one event stream open for the trip while `enabled` (the trip loaded, so the person
 * is a member). The browser's EventSource retries a dropped connection on its own every
 * 5 s (the server's `retry`) but gives up for good on an error answer, such as a 401 after
 * the session ends; this hook closes it on any error and reconnects with its own backoff.
 */
export function useTripEvents(tripId: string, enabled: boolean): LiveStatus {
  const queryClient = useQueryClient();
  // Kept with its trip, so moving to another trip starts again at "connecting".
  const [state, setState] = useState<{ tripId: string; status: LiveStatus } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let opened = false;

    function connect() {
      const stream = new EventSource(`/api/trips/${encodeURIComponent(tripId)}/events`);
      source = stream;
      stream.addEventListener('open', () => {
        catchUp(queryClient, tripId, opened);
        opened = true;
        failures = 0;
        setState({ tripId, status: 'open' });
      });
      for (const type of EVENT_TYPES) {
        stream.addEventListener(type, (event: MessageEvent<string>) =>
          applyEvent(queryClient, tripId, type, event.data),
        );
      }
      stream.addEventListener('error', () => {
        stream.close();
        setState({ tripId, status: 'reconnecting' });
        retry = setTimeout(connect, reconnectDelayMs(failures));
        failures += 1;
      });
    }

    connect();
    return () => {
      clearTimeout(retry);
      source?.close();
    };
  }, [enabled, queryClient, tripId]);

  return state?.tripId === tripId ? state.status : 'connecting';
}
