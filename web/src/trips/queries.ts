import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createTrip, getTrip, listTrips, tripKey, TRIPS_KEY } from '../api/trips.ts';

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
