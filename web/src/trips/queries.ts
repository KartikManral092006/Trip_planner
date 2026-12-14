import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  createTrip,
  deleteTrip,
  getTrip,
  listTrips,
  tripKey,
  TRIPS_KEY,
  type Trip,
} from '../api/trips.ts';

export function useTrips() {
  return useQuery({ queryKey: TRIPS_KEY, queryFn: listTrips });
}

export function useTrip(tripId: string) {
  return useQuery({ queryKey: tripKey(tripId), queryFn: () => getTrip(tripId) });
}

/** Creates a trip; the new trip is cached for its page and the list is read again. */
export function useCreateTrip() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createTrip,
    onSuccess: (trip) => {
      queryClient.setQueryData(tripKey(trip.id), trip);
      // exact: ['trips'] is also the start of every single trip's key.
      void queryClient.invalidateQueries({ queryKey: TRIPS_KEY, exact: true });
    },
  });
}

/** What My trips shows after a trip was deleted (in the page's location state). */
export interface DeletedTripNotice {
  deletedTrip: string;
}

/**
 * Deletes a trip and goes to My trips, which says so. As with signing out (auth/session.ts),
 * the page change happens in the mutation's own callback, before the trip's cached data is
 * dropped, so the trip page never shows "Trip not found" on the way out.
 */
export function useDeleteTrip(trip: Pick<Trip, 'id' | 'title'>) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => deleteTrip(trip.id),
    onSuccess: () => {
      const notice: DeletedTripNotice = { deletedTrip: trip.title };
      void navigate('/', { replace: true, state: notice });
      queryClient.setQueryData<Trip[]>(TRIPS_KEY, (trips) =>
        trips?.filter((other) => other.id !== trip.id),
      );
      queryClient.removeQueries({ queryKey: tripKey(trip.id) });
      void queryClient.invalidateQueries({ queryKey: TRIPS_KEY, exact: true });
    },
  });
}
