import { useEffect, useRef, useState } from 'react';
import type { Trip } from '../../api/trips.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { dangerButton, quietButton, secondaryButton } from '../../lib/ui.ts';
import { useDeleteTrip } from '../../trips/queries.ts';

/**
 * The owner deletes the trip for everyone (PLAN.md section 15, D72). Two steps: the first
 * button only asks, the second deletes. Deletion is real: the API removes the trip with
 * its plans, conversation, runs, invites and budgets.
 */
export function DeleteTripSection({
  trip,
  memberCount,
}: {
  trip: Trip;
  memberCount: number | undefined;
}) {
  const remove = useDeleteTrip(trip);
  const [asking, setAsking] = useState(false);
  const questionRef = useRef<HTMLParagraphElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  // Focus follows the step: to the question when it opens, back to the button when kept.
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    if (moves === 0) return;
    (asking ? questionRef : openerRef).current?.focus();
  }, [moves, asking]);

  function ask(open: boolean) {
    remove.reset();
    setAsking(open);
    setMoves((count) => count + 1);
  }

  const everyone =
    memberCount === undefined || memberCount <= 1 ? '' : ` for all ${memberCount} members`;

  return (
    <section aria-labelledby="delete-trip-heading" className="flex flex-col gap-3">
      <h2 id="delete-trip-heading" className="text-xl font-bold">
        Delete this trip
      </h2>
      <p className="max-w-prose">
        Deleting removes the trip for everyone: its plans, the conversation with the assistant,
        invites and budgets. Members lose access to it. This cannot be undone.
      </p>
      {asking ? (
        <div className="flex max-w-prose flex-col gap-4 rounded-md border-2 border-danger bg-danger-wash p-4">
          <p ref={questionRef} tabIndex={-1} className="font-semibold">
            Delete “{trip.title}”{everyone}?
          </p>
          {remove.isError ? <FormAlert>{remove.error.message}</FormAlert> : null}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={dangerButton}
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? 'Deleting…' : 'Delete the trip'}
            </button>
            <button
              type="button"
              className={quietButton}
              disabled={remove.isPending}
              onClick={() => ask(false)}
            >
              Keep the trip
            </button>
          </div>
          <SlowNotice pending={remove.isPending} />
        </div>
      ) : (
        <button
          ref={openerRef}
          type="button"
          className={`${secondaryButton} self-start`}
          onClick={() => ask(true)}
        >
          Delete this trip
        </button>
      )}
    </section>
  );
}
