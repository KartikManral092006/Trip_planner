import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getRun,
  listMessages,
  messagesKey,
  runKey,
  startRun,
  stopRun,
  type RunWithSteps,
} from '../api/agent.ts';
import { ApiError } from '../api/client.ts';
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

/** Asks the assistant. Pending until the conversation shows the request. */
export function useStartRun(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (message: string) => startRun(tripId, message),
    onSuccess: (run) => {
      // The run shows as working at once; a step that already arrived is kept.
      queryClient.setQueryData<RunWithSteps>(
        runKey(tripId, run.id),
        (known) => known ?? { ...run, steps: [] },
      );
      return queryClient.invalidateQueries({ queryKey: messagesKey(tripId) });
    },
    onError: (error) => {
      // Someone else's run is going: read the conversation so it shows.
      if (error instanceof ApiError && error.code === 'RUN_ACTIVE') {
        void queryClient.invalidateQueries({ queryKey: messagesKey(tripId) });
      }
    },
  });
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
