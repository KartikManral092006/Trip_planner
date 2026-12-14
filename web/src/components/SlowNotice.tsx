import { useDelayedFlag } from '../lib/useDelayedFlag.ts';
import { SLOW_REQUEST_MS } from '../lib/ui.ts';

/**
 * Says the server may be starting up when a request is slow. The free host stops the
 * server when nobody uses it, and starting it again can take about a minute (PLAN.md
 * section 13). The live region stays in the page so the message is announced.
 */
export function SlowNotice({ pending }: { pending: boolean }) {
  const slow = useDelayedFlag(pending, SLOW_REQUEST_MS);
  return (
    <p role="status" className="text-sm text-muted">
      {slow ? 'Still working. If Tripwise was asleep, it can take up to a minute to start.' : null}
    </p>
  );
}
