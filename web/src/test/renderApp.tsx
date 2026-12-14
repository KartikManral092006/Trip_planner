import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { AppRoutes } from '../App.tsx';
import { ROUTER_OPTIONS } from '../lib/router.ts';
import { createQueryClient } from '../lib/queryClient.ts';

/**
 * Shows the router's current address, so tests can check where a redirect went, and
 * stands in for the browser's Back button.
 */
function CurrentLocation() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{location.pathname + location.search}</output>
      <button type="button" onClick={() => void navigate(-1)}>
        Browser back
      </button>
    </>
  );
}

/**
 * The whole app at `path` (after `earlierPaths` in the history), with a fresh cache set up as the app's own, except that it
 * never retries (so a failed request fails the test at once), and a router in memory
 * instead of the browser's address bar.
 */
export function renderApp(path: string, earlierPaths: string[] = []) {
  const queryClient = createQueryClient();
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[...earlierPaths, path]} {...ROUTER_OPTIONS}>
        <AppRoutes />
        <CurrentLocation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user, queryClient, ...view };
}
