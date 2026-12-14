import { useId, useState } from 'react';
import { Link } from 'react-router';
import type { RunWithSteps } from '../../api/agent.ts';
import type { Trip } from '../../api/trips.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { secondaryButton, textLink } from '../../lib/ui.ts';
import { useRun, useStopRun } from '../../trips/assistantQueries.ts';
import type { LiveStatus } from '../../trips/liveUpdates.ts';
import { describeSteps, lastSavedVersion, runOutcome, savedADraft } from '../../trips/steps.ts';

/** The Plan tab, opened at the version the run saved last when the run said which. */
const draftLink = (tripId: string, version: number | null) =>
  version === null ? `/trips/${tripId}` : `/trips/${tripId}?version=${version}`;

// A button that reads as a link, aligned with the text above it (no padding of its own).
const linkButton = `inline-flex h-10 items-center ${textLink}`;

/**
 * What the assistant did for one request. The latest run starts open and follows along
 * live; earlier ones are read only when someone opens them.
 */
export function RunSteps({
  trip,
  runId,
  latest,
  live,
}: {
  trip: Trip;
  runId: string;
  latest: boolean;
  live: LiveStatus;
}) {
  const [open, setOpen] = useState(latest);
  const panelId = useId();
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        className={linkButton + ' self-start'}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {open ? "Hide the assistant's steps" : "Show the assistant's steps"}
      </button>
      <div id={panelId} hidden={!open}>
        {open ? <RunPanel trip={trip} runId={runId} live={live} /> : null}
      </div>
    </div>
  );
}

function RunPanel({ trip, runId, live }: { trip: Trip; runId: string; live: LiveStatus }) {
  const run = useRun(trip.id, runId, live);
  if (run.isPending) {
    return (
      <p role="status" className="text-muted">
        Loading the steps…
      </p>
    );
  }
  if (run.isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-1">
        <p className="font-semibold text-danger">Couldn't load the steps. {run.error.message}</p>
        <button type="button" className={linkButton} onClick={() => void run.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  return <RunRoute run={run.data} trip={trip} />;
}

/**
 * The steps drawn as a route, the app's picture of a trip coming together: one stop per
 * step, ending at how the run stands. The line and dots are decoration (aria-hidden); the
 * words carry the meaning. New steps are announced politely (role="log").
 */
function RunRoute({ run, trip }: { run: RunWithSteps; trip: Trip }) {
  const stop = useStopRun(trip.id);
  const lines = describeSteps(run.steps, trip.destination.name);
  const running = run.status === 'running';
  const canStop = trip.myRole !== 'viewer';

  const endStop =
    run.status === 'failed'
      ? 'border-danger bg-paper'
      : run.status === 'stopped'
        ? 'border-marigold bg-paper'
        : 'border-marigold bg-marigold' + (running ? ' motion-safe:animate-pulse' : '');

  return (
    <div className="flex flex-col gap-4">
      <div role="log" aria-label="The assistant's steps">
        <ol className="flex flex-col gap-4">
          {lines.map((line) => (
            <li key={line.stepNo} className="relative pl-9">
              {/* The leg to the next stop: from this dot's centre (top-3) past the gap
                  (gap-4) to the next dot's centre. The last leg reaches the end stop. */}
              <span
                aria-hidden="true"
                className="absolute top-3 -bottom-7 left-1.75 w-0.5 bg-mist"
              />
              <span
                aria-hidden="true"
                className={
                  'absolute top-1 left-0 size-4 rounded-full border-[3px] bg-paper ' +
                  (line.ok ? 'border-marigold' : 'border-danger')
                }
              />
              <p className="break-words">{line.action}</p>
              {line.outcome === null ? null : (
                <p className={'text-sm ' + (line.ok ? 'text-muted' : 'font-semibold text-danger')}>
                  {line.outcome}
                </p>
              )}
            </li>
          ))}
        </ol>
      </div>
      <div className="relative flex flex-col items-start gap-3 pl-9">
        <span
          aria-hidden="true"
          className={'absolute top-1 left-0 size-4 rounded-full border-[3px] ' + endStop}
        />
        <p
          role="status"
          className={'font-semibold ' + (run.status === 'failed' ? 'text-danger' : '')}
        >
          {stop.isPending ? 'Stopping…' : runOutcome(run)}
        </p>
        {running && canStop ? (
          <button
            type="button"
            className={secondaryButton}
            disabled={stop.isPending}
            onClick={() => stop.mutate(run.id)}
          >
            Stop the assistant
          </button>
        ) : null}
        {stop.isError ? <FormAlert>{stop.error.message}</FormAlert> : null}
        <SlowNotice pending={stop.isPending} />
        {savedADraft(run.steps) && !running ? (
          <p>
            <Link to={draftLink(trip.id, lastSavedVersion(run.steps))} className={textLink}>
              See the draft plan
            </Link>
          </p>
        ) : null}
      </div>
    </div>
  );
}
