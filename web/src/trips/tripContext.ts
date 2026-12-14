import { useOutletContext } from 'react-router';
import type { Trip } from '../api/trips.ts';
import type { LiveStatus } from './liveUpdates.ts';

/** What TripPage passes to its tabs: the trip, loaded once, and its live updates' state. */
export interface TripOutletContext {
  trip: Trip;
  live: LiveStatus;
}

/** The trip a tab belongs to. */
export function useTripContext(): Trip {
  return useOutletContext<TripOutletContext>().trip;
}

/** Whether the trip's live updates are flowing (trips/liveUpdates.ts). */
export function useLiveStatus(): LiveStatus {
  return useOutletContext<TripOutletContext>().live;
}
