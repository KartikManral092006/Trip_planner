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
import { TRIPS_KEY } from '../api/trips.ts';

export function useMembers(tripId: string) {
  return useQuery({ queryKey: membersKey(tripId), queryFn: () => listMembers(tripId) });
}

export function useCategoryBudgets(tripId: string) {
  return useQuery({ queryKey: budgetsKey(tripId), queryFn: () => getCategoryBudgets(tripId) });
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
    },
  });
}

export function useReplaceCategoryBudgets(tripId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (budgets: CategoryBudgets) => replaceCategoryBudgets(tripId, budgets),
    onSuccess: (saved) => queryClient.setQueryData(budgetsKey(tripId), saved),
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
