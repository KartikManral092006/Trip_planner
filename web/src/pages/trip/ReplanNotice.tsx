import { Link } from 'react-router';
import type { Trip } from '../../api/trips.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { primaryButton, textLink } from '../../lib/ui.ts';
import { useStartReplan } from '../../trips/assistantQueries.ts';

/*
 * Why the accepted plan needs a re-plan, and the button that asks for one (D76, D78, D80).
 * The server works the reasons out; nothing re-plans on its own, because each run uses one
 * of the day's few assistant runs.
 */

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function ReplanNotice({ trip }: { trip: Trip }) {
  const replan = useStartReplan(trip.id);
  const { needed, acceptedVersionNo, planErrors, weatherAlerts } = trip.replan;
  // Gone once the flag clears: a new version was accepted, or the change was undone.
  if (!needed) return null;

  return (
    <section
      aria-labelledby="replan-heading"
      className="flex flex-col gap-3 rounded-md border-l-4 border-marigold bg-white p-4"
    >
      <h2 id="replan-heading" className="text-xl font-bold">
        {replan.isSuccess ? 'Re-planning' : 'The accepted plan needs a re-plan'}
      </h2>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {planErrors > 0 ? (
          <li>
            After a change to the trip, version {acceptedVersionNo} has{' '}
            {plural(planErrors, 'error', 'errors')}.{' '}
            <Link to={`/trips/${trip.id}?version=${acceptedVersionNo}`} className={textLink}>
              See version {acceptedVersionNo}
            </Link>
          </li>
        ) : null}
        {weatherAlerts > 0 ? (
          <li>
            The forecast now gives a high chance of rain during{' '}
            {plural(weatherAlerts, 'outdoor item', 'outdoor items')} of version {acceptedVersionNo}.
          </li>
        ) : null}
      </ul>
      {replan.isSuccess ? null : trip.myRole === 'viewer' ? (
        <p className="text-muted">The trip owner or an editor can ask the assistant to re-plan.</p>
      ) : (
        <div className="flex flex-col items-start gap-2">
          <button
            type="button"
            className={primaryButton}
            disabled={replan.isPending}
            onClick={() => replan.mutate()}
          >
            {replan.isPending ? 'Asking…' : 'Ask the assistant to re-plan'}
          </button>
          <p className="text-sm text-muted">
            It drafts a new version for the group; the owner still accepts it. This uses one of
            today’s assistant runs.
          </p>
          <SlowNotice pending={replan.isPending} />
        </div>
      )}
      {replan.isError ? <FormAlert>{replan.error.message}</FormAlert> : null}
      {/* Always there, so screen readers hear it fill; it takes no gap while empty. */}
      <p role="status" className="font-semibold empty:-mt-3">
        {replan.isSuccess ? (
          <>
            The assistant is working on a new version.{' '}
            <Link to={`/trips/${trip.id}/assistant`} className={textLink}>
              Follow it on the Assistant tab
            </Link>
          </>
        ) : null}
      </p>
    </section>
  );
}
