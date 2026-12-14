import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { useLogout, useSession } from '../auth/session.ts';
import { quietButton } from '../lib/ui.ts';
import { SiteFooter } from './SiteFooter.tsx';

/** Every page: a skip link, the header, the page itself, and the data credits. */
export function Layout() {
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only rounded-md bg-cobalt px-4 py-2 font-semibold text-white focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-10"
      >
        Skip to main content
      </a>
      <SiteHeader />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-5 py-8 sm:py-12">
        <Outlet />
      </main>
      <SiteFooter />
    </div>
  );
}

function SiteHeader() {
  const session = useSession();
  const user = session.data;
  return (
    <header className="border-b border-mist">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-5 py-3">
        <Link to="/" className="text-xl font-bold tracking-tight text-ink">
          Tripwise
        </Link>
        {user ? (
          <nav aria-label="Main" className="flex min-w-0 items-center gap-1 sm:gap-4">
            <NavLink
              to="/"
              end
              className={({ isActive }) =>
                'rounded-md px-3 py-2 font-semibold ' +
                (isActive
                  ? 'text-ink underline decoration-marigold decoration-4 underline-offset-8'
                  : 'text-cobalt')
              }
            >
              My trips
            </NavLink>
            <SignOut name={user.displayName} />
          </nav>
        ) : null}
      </div>
    </header>
  );
}

function SignOut({ name }: { name: string }) {
  const logout = useLogout();
  const navigate = useNavigate();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="hidden max-w-40 truncate text-muted sm:inline" title={name}>
        {name}
      </span>
      <button
        type="button"
        className={quietButton}
        disabled={logout.isPending}
        onClick={() =>
          logout.mutate(undefined, { onSuccess: () => void navigate('/login', { replace: true }) })
        }
      >
        {logout.isPending ? 'Signing out…' : 'Sign out'}
      </button>
      {logout.isError ? (
        <span role="alert" className="text-sm font-semibold text-danger">
          Sign out failed. Try again.
        </span>
      ) : null}
    </div>
  );
}
