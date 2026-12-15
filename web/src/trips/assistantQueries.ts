import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRun,
  listMessages,
  messagesKey,
  runKey,
  startReplan,
  startRun,
  stopRun,
  type Run,
  type RunWithSteps,
} from '../api/agent.ts';
import { ApiError } from '../api/client.ts';
import { tripKey } from '../api/trips.ts';
import type { LiveStatus } from './liveUpdates.ts';

/*
 * The Assistant tab's data. Live events (trips/liveUpdates.ts) mark it out of date as runs
 * move on; these hooks only read and change it.
 */

/** How often a running run is read while live updates are not flowing. */
export const RUN_POLL_MS = 10_000;

export function useMessages(tripId: string) {
  return useQuery({ queryKey: messagesKey(tripId), queryFn: () => listMessages(tripId) });
}

/**
 * One run with its steps; nothing is read while `runId` is null. Events keep a running
 * run up to date; while they are down, it is read every 10 s instead, so the page never
 * stays on "Working on it" after the run ended.
 */
export function useRun(tripId: string, runId: string | null, live: LiveStatus) {
  return useQuery({
    queryKey: runKey(tripId, runId ?? ''),
    queryFn: runId === null ? skipToken : () => getRun(runId),
    refetchInterval: (query) =>
      query.state.data?.status === 'running' && live !== 'open' ? RUN_POLL_MS : false,
  });
}

/** What both ways of starting a run do once it started, or was refused. */
function useRunStarted(tripId: string) {
  const queryClient = useQueryClient();
  return {
    onSuccess: (run: Run) => {
      // The run shows as working at once; a step that already arrived is kept.
      queryClient.setQueryData<RunWithSteps>(
        runKey(tripId, run.id),
        (known) => known ?? { ...run, steps: [] },
      );
      return queryClient.invalidateQueries({ queryKey: messagesKey(tripId) });
    },
    onError: (error: Error) => {
      // Someone else's run is going: read the conversation so it shows.
      if (error instanceof ApiError && error.code === 'RUN_ACTIVE') {
        void queryClient.invalidateQueries({ queryKey: messagesKey(tripId) });
      }
      // The plan was fixed meanwhile: read the trip, so the notice goes away.
      if (error instanceof ApiError && error.code === 'REPLAN_NOT_NEEDED') {
        void queryClient.invalidateQueries({ queryKey: tripKey(tripId), exact: true });
      }
    },
  };
}

/** Asks the assistant. Pending until the conversation shows the request. */
export function useStartRun(tripId: string) {
  const started = useRunStarted(tripId);
  return useMutation({ mutationFn: (message: string) => startRun(tripId, message), ...started });
}

/** The Re-plan button (D78): the server writes the request. */
export function useStartReplan(tripId: string) {
  const started = useRunStarted(tripId);
  return useMutation({ mutationFn: () => startReplan(tripId), ...started });
}

/** Stops a run. Pending until the run, and any summary it left, are read again. */
export function useStopRun(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => stopRun(runId),
    onSuccess: (run) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: runKey(tripId, run.id) }),
        queryClient.invalidateQueries({ queryKey: messagesKey(tripId) }),
      ]),
  });
}
