import { useOutletContext } from 'react-router';
import type { Trip } from '../api/trips.ts';

/** The trip a tab belongs to, loaded once by TripPage and passed to its tabs. */
export function useTripContext(): Trip {
  return useOutletContext<Trip>();
}
