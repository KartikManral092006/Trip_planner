import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  acceptInvite,
  budgetsKey,
  createInvite,
  getCategoryBudgets,
  inviteKey,
  listMembers,
  membersKey,
  previewInvite,
  replaceCategoryBudgets,
  updateMyPreferences,
  type CategoryBudgets,
  type InviteRole,
  type Member,
  type MyPreferences,
} from '../api/group.ts';
import { plansKey } from '../api/plans.ts';
import { tripKey, TRIPS_KEY } from '../api/trips.ts';

export function useMembers(tripId: string) {
  return useQuery({ queryKey: membersKey(tripId), queryFn: () => listMembers(tripId) });
}

export function useCategoryBudgets(tripId: string) {
  return useQuery({ queryKey: budgetsKey(tripId), queryFn: () => getCategoryBudgets(tripId) });
}

/**
 * A budget, pace or daily spending change makes the server check the plans again (D78):
 * read them and the trip's re-plan flag, without waiting for the live event, which may be
 * down.
 */
function readPlansAgain(queryClient: ReturnType<typeof useQueryClient>, tripId: string) {
  void queryClient.invalidateQueries({ queryKey: tripKey(tripId), exact: true });
  void queryClient.invalidateQueries({ queryKey: plansKey(tripId) });
}

/** Saves the person's own preferences and puts the answer into the members list. */
export function useUpdateMyPreferences(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (preferences: MyPreferences) => updateMyPreferences(tripId, preferences),
    onSuccess: (saved) => {
      queryClient.setQueryData<Member[]>(membersKey(tripId), (members) =>
        members?.map((member) => (member.userId === saved.userId ? saved : member)),
      );
      readPlansAgain(queryClient, tripId);
    },
  });
}

export function useReplaceCategoryBudgets(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (budgets: CategoryBudgets) => replaceCategoryBudgets(tripId, budgets),
    onSuccess: (saved) => {
      queryClient.setQueryData(budgetsKey(tripId), saved);
      readPlansAgain(queryClient, tripId);
    },
  });
}

export function useCreateInvite(tripId: string) {
  return useMutation({ mutationFn: (role: InviteRole) => createInvite(tripId, role) });
}

export function useInvitePreview(token: string) {
  return useQuery({ queryKey: inviteKey(token), queryFn: () => previewInvite(token) });
}

/**
 * Joins the trip. Everything cached about trips is read again: the list gains the trip,
 * and a visit to the trip before joining may have cached "Trip not found".
 */
export function useAcceptInvite(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => acceptInvite(token),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: TRIPS_KEY }),
  });
}
