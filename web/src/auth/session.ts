import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchCurrentUser, login, logout, register, type User } from '../api/auth.ts';

/*
 * Who is signed in, kept in TanStack Query under one key. Signing in or out replaces it
 * and drops everything else cached, so one person's trips never show for the next.
 */

export const SESSION_KEY = ['session'] as const;

export function useSession() {
  return useQuery({ queryKey: SESSION_KEY, queryFn: fetchCurrentUser, staleTime: 5 * 60_000 });
}

function useStartSession() {
  const queryClient = useQueryClient();
  return (user: User | null) => {
    // Not queryClient.clear(): that would also remove the session query, leaving the
    // components that watch it attached to the removed copy, so they would never see
    // the new user. Everything else goes; the session is updated in place.
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== SESSION_KEY[0] });
    queryClient.setQueryData(SESSION_KEY, user);
  };
}

export function useLogin() {
  const startSession = useStartSession();
  return useMutation({ mutationFn: login, onSuccess: startSession });
}

export function useRegister() {
  const startSession = useStartSession();
  return useMutation({ mutationFn: register, onSuccess: startSession });
}

export function useLogout() {
  const startSession = useStartSession();
  return useMutation({ mutationFn: logout, onSuccess: () => startSession(null) });
}
