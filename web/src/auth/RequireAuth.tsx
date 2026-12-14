import { Navigate, Outlet, useLocation } from 'react-router';
import { PageError, PageLoading } from '../components/PageStatus.tsx';
import { safeNext } from '../lib/safeNext.ts';
import { useSession } from './session.ts';

/**
 * Pages for signed-in members only. Anyone else goes to the sign-in page, which brings
 * them back here afterwards. The API checks every request anyway; this only spares people
 * a page full of "sign in required" errors.
 */
export function RequireAuth() {
  const session = useSession();
  const location = useLocation();

  if (session.isPending) return <PageLoading label="Checking your sign-in…" />;
  if (session.isError) {
    return (
      <PageError
        title="Couldn't check your sign-in"
        message={session.error.message}
        onRetry={() => void session.refetch()}
      />
    );
  }
  if (!session.data) {
    const next = location.pathname + location.search;
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <Outlet />;
}

/** The sign-in and sign-up pages: someone already signed in goes on to where they were headed. */
export function PublicOnly() {
  const session = useSession();
  const location = useLocation();
  if (session.data) {
    const next = new URLSearchParams(location.search).get('next');
    return <Navigate to={safeNext(next)} replace />;
  }
  // While the session is loading or failed, the form is still usable.
  return <Outlet />;
}
