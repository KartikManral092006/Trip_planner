import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  deleteAccount,
  fetchCurrentUser,
  login,
  logout,
  register,
  type User,
} from '../api/auth.ts';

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

/**
 * Signs out and goes to the sign-in page. The page change happens here, in the mutation's
 * own callback: a callback passed to mutate() is skipped once its component unmounts, and
 * the Sign out button unmounts as soon as nobody is signed in. The page change is an
 * urgent update (lib/router.ts), so it renders no later than the cleared session, and
 * RequireAuth never sees the page being left with nobody signed in (which would send the
 * person to /login?next= that page).
 */
export function useLogout() {
  const startSession = useStartSession();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: logout,
    onSuccess: () => {
      void navigate('/login', { replace: true });
      startSession(null);
    },
  });
}

/** What the sign-in page shows after an account was deleted (in its location state). */
export interface AccountDeletedNotice {
  accountDeleted: true;
}

/** Deletes the account, then leaves for the sign-in page as signing out does. */
export function useDeleteAccount() {
  const startSession = useStartSession();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: deleteAccount,
    onSuccess: () => {
      const notice: AccountDeletedNotice = { accountDeleted: true };
      void navigate('/login', { replace: true, state: notice });
      startSession(null);
    },
  });
}
