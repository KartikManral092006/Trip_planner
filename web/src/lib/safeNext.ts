/**
 * Where to go after signing in, from the ?next= parameter. Only a path on this site is
 * allowed, so a link such as /login?next=https://evil.example cannot send someone away
 * after they sign in (an open redirect). Anything else, and the sign-in pages themselves,
 * become "/".
 */
export function safeNext(next: string | null | undefined): string {
  if (!next?.startsWith('/')) return '/';
  // "//host" and "/\host" are read by browsers as another site.
  if (next.startsWith('//') || next.startsWith('/\\')) return '/';
  // Control characters (a tab or newline inside "/\t/host") are dropped by URL parsers.
  if (/\p{Cc}/u.test(next)) return '/';
  const path = next.split(/[?#]/)[0];
  if (path === '/login' || path === '/register') return '/';
  return next;
}
