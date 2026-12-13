import { readFileSync } from 'node:fs';

/** The server package's version, sent in the User-Agent to external services. */
export function appVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version?: unknown;
  };
  if (typeof pkg.version !== 'string') throw new Error('server/package.json has no version');
  return pkg.version;
}
