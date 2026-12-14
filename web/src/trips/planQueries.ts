import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  acceptPlan,
  forecastKey,
  getForecast,
  getPlan,
  listPlans,
  planKey,
  plansKey,
  updatePlanItem,
  type ItemChange,
  type Plan,
} from '../api/plans.ts';
import { ApiError } from '../api/client.ts';

/*
 * The Plan tab's data. Live events (trips/liveUpdates.ts) mark it out of date when a plan
 * is saved or accepted; item edits come back in the answer to the edit itself.
 */

export function usePlans(tripId: string) {
  return useQuery({ queryKey: plansKey(tripId), queryFn: () => listPlans(tripId) });
}

/** One version with its days and report; nothing is read while `planId` is null. */
export function usePlan(tripId: string, planId: string | null) {
  return useQuery({
    queryKey: planKey(tripId, planId ?? ''),
    queryFn: planId === null ? skipToken : () => getPlan(planId),
  });
}

export function useForecast(tripId: string) {
  return useQuery({ queryKey: forecastKey(tripId), queryFn: () => getForecast(tripId) });
}

/** The answer is the plan checked again: it replaces the cached copy. */
function useKeepPlan(tripId: string) {
  const queryClient = useQueryClient();
  return (plan: Plan) => {
    queryClient.setQueryData(planKey(tripId, plan.id), plan);
    // Error counts and statuses in the version list changed too.
    return queryClient.invalidateQueries({ queryKey: plansKey(tripId), exact: true });
  };
}

export function useAcceptPlan(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (planId: string) => acceptPlan(planId),
    onSuccess: (plan) => {
      queryClient.setQueryData(planKey(tripId, plan.id), plan);
      // The previously accepted version is now superseded: read the others again.
      return queryClient.invalidateQueries({
        queryKey: plansKey(tripId),
        predicate: (query) => query.queryKey[3] !== plan.id,
      });
    },
    onError: (error, planId) => {
      // Refused for errors found just now: the stored report changed, so show it.
      if (error instanceof ApiError && error.code === 'PLAN_HAS_ERRORS') {
        void queryClient.invalidateQueries({ queryKey: planKey(tripId, planId) });
        void queryClient.invalidateQueries({ queryKey: plansKey(tripId), exact: true });
      }
    },
  });
}

export function useUpdatePlanItem(tripId: string) {
  const keepPlan = useKeepPlan(tripId);
  return useMutation({
    mutationFn: ({ itemId, change }: { itemId: string; change: ItemChange }) =>
      updatePlanItem(itemId, change),
    onSuccess: (plan) => keepPlan(plan),
  });
}
