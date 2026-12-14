/**
 * Options for the router, shared by main.tsx and the tests. useTransitions: false makes a
 * page change render at once, in order with other updates. Left on (React Router's
 * default), a page change waits as a low-priority transition while an urgent update, such
 * as clearing the session on sign-out, renders first on the old page: RequireAuth then
 * sees nobody signed in and redirects with ?next= back to the page being left. The app
 * uses no Suspense or lazy routes, so transitions bring it nothing. Revisit if it does.
 */
export const ROUTER_OPTIONS = { useTransitions: false } as const;
