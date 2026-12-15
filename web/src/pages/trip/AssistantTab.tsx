import { useId, useState, type FormEvent } from 'react';
import { MESSAGE_MAX_LENGTH, type TripMessage } from '../../api/agent.ts';
import { ApiError } from '../../api/client.ts';
import type { Trip } from '../../api/trips.ts';
import { useSession } from '../../auth/session.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { PageError, PageLoading } from '../../components/PageStatus.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { multilineTextProblem } from '../../lib/plainText.ts';
import { primaryButton } from '../../lib/ui.ts';
import { useFocusFirstError } from '../../lib/useFocusFirstError.ts';
import { useMessages, useRun, useStartRun } from '../../trips/assistantQueries.ts';
import type { LiveStatus } from '../../trips/liveUpdates.ts';
import { useLiveStatus, useTripContext } from '../../trips/tripContext.ts';
import { RunSteps } from './RunSteps.tsx';
import { VotesSection } from './VotesSection.tsx';

// Local time: when the person reading it would have seen the message.
const MESSAGE_TIME = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

/** The API's own words for a request sent while a run is going (RUN_ACTIVE). */
const WORKING_MESSAGE = 'The assistant is already working on this trip. Wait for it, or stop it.';

/**
 * The group's conversation with the planning assistant and, under each request, what the
 * assistant did. Owners and editors ask and stop; viewers follow along (D20).
 */
export function AssistantTab() {
  const trip = useTripContext();
  const live = useLiveStatus();
  const messages = useMessages(trip.id);
  // The newest run: requests and the assistant's summaries both name their run.
  const latestRunId = messages.data?.findLast((message) => message.runId !== null)?.runId ?? null;
  const latestRun = useRun(trip.id, latestRunId, live);
  const canAsk = trip.myRole !== 'viewer';

  return (
    <div className="flex max-w-3xl flex-col gap-12">
      <title>{`Assistant | ${trip.title} | Tripwise`}</title>
      {/* First: an open vote waits for every member, viewers included. */}
      <VotesSection trip={trip} />
      <section aria-labelledby="conversation-heading" className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h2 id="conversation-heading" className="text-xl font-bold">
            Conversation
          </h2>
          {/* Always in the page, so the change is announced. */}
          <p role="status" className="text-muted">
            {live === 'reconnecting' ? 'Live updates paused. Reconnecting…' : null}
          </p>
        </div>
        {messages.isPending ? (
          <PageLoading label="Loading the conversation…" />
        ) : messages.isError ? (
          <PageError
            level={2}
            title="Couldn't load the conversation"
            message={messages.error.message}
            onRetry={() => void messages.refetch()}
          />
        ) : messages.data.length === 0 ? (
          <EmptyConversation />
        ) : (
          <Conversation
            messages={messages.data}
            trip={trip}
            latestRunId={latestRunId}
            live={live}
          />
        )}
      </section>
      {canAsk ? (
        <AskForm trip={trip} working={latestRun.data?.status === 'running'} />
      ) : (
        <p className="max-w-prose text-muted">
          Only the trip owner and editors can ask the assistant. You can follow its work here.
        </p>
      )}
    </div>
  );
}

function EmptyConversation() {
  return (
    <div className="flex max-w-prose flex-col gap-2">
      <p className="text-lg">No one has asked the assistant yet.</p>
      <p className="text-muted">
        It finds places on OpenStreetMap, checks travel times and the weather, and saves a
        day-by-day draft plan. Every draft is checked for travel time, long days and budget, and the
        group sees it in the Plan tab.
      </p>
    </div>
  );
}

/** Oldest first, as the API sends them. Each request is followed by its run's steps. */
function Conversation({
  messages,
  trip,
  latestRunId,
  live,
}: {
  messages: TripMessage[];
  trip: Trip;
  latestRunId: string | null;
  live: LiveStatus;
}) {
  const myId = useSession().data?.id;
  return (
    <ol className="flex flex-col gap-8">
      {messages.map((message) => (
        <li key={message.id} className="flex flex-col gap-3">
          {message.role === 'user' ? (
            <MemberRequest message={message} mine={message.author?.id === myId} />
          ) : (
            <AssistantReply message={message} />
          )}
          {message.role === 'user' && message.runId !== null ? (
            <RunSteps
              trip={trip}
              runId={message.runId}
              latest={message.runId === latestRunId}
              live={live}
            />
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function Sent({ at }: { at: string }) {
  return (
    <time dateTime={at} className="text-sm text-muted">
      {MESSAGE_TIME.format(new Date(at))}
    </time>
  );
}

/** A member's words: untrusted text, shown as text with its line breaks. */
function MemberRequest({ message, mine }: { message: TripMessage; mine: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <p>
        <span className="font-semibold">
          {message.author?.displayName ?? 'A member'}
          {mine ? ' (you)' : ''}
        </span>{' '}
        <Sent at={message.createdAt} />
      </p>
      <p className="break-words whitespace-pre-line">{message.content}</p>
    </div>
  );
}

/** The assistant's summary: model text, untrusted like any other, shown as text. */
function AssistantReply({ message }: { message: TripMessage }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border-l-4 border-marigold bg-white p-4">
      <p>
        <span className="font-semibold">Assistant</span> <Sent at={message.createdAt} />
      </p>
      <p className="break-words whitespace-pre-line">{message.content}</p>
    </div>
  );
}

function AskForm({ trip, working }: { trip: Trip; working: boolean }) {
  const start = useStartRun(trip.id);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const { formRef, requestFocus } = useFocusFirstError();
  const id = useId();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (start.isPending) return;
    setFormError(null);
    const problem = multilineTextProblem(
      message,
      MESSAGE_MAX_LENGTH,
      'Write what you would like the assistant to plan.',
    );
    if (problem) {
      setError(problem);
      requestFocus();
      return;
    }
    setError(undefined);
    if (working) {
      setFormError(WORKING_MESSAGE);
      return;
    }
    start.mutate(message.trim(), {
      onSuccess: () => setMessage(''),
      onError: (failure) => {
        const fields = failure instanceof ApiError ? failure.fieldErrors() : {};
        if (fields.message) {
          setError(fields.message);
          requestFocus();
        } else {
          setFormError(failure.message);
        }
      },
    });
  }

  const describedBy = [`${id}-hint`, `${id}-count`, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <section aria-labelledby="ask-heading" className="flex flex-col gap-4">
      <h2 id="ask-heading" className="text-xl font-bold">
        Ask the assistant
      </h2>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="font-semibold">
            Your request
          </label>
          <p id={`${id}-hint`} className="text-sm text-muted">
            Say what the group would like, such as “three relaxed days with old forts, markets and
            local food, and evenings free”.
          </p>
          <textarea
            id={id}
            name="message"
            rows={4}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={
              'rounded-md border bg-white px-3 py-2 text-base text-ink ' +
              (error ? 'border-2 border-danger' : 'border-muted')
            }
          />
          <p id={`${id}-count`} className="text-sm text-muted">
            {message.trim().length.toLocaleString('en-IN')} of{' '}
            {MESSAGE_MAX_LENGTH.toLocaleString('en-IN')} characters
          </p>
          {error ? (
            <p id={`${id}-error`} className="text-sm font-semibold text-danger">
              Error: {error}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-start gap-2">
          <button type="submit" className={primaryButton} disabled={start.isPending}>
            {start.isPending ? 'Sending…' : 'Ask the assistant'}
          </button>
          <SlowNotice pending={start.isPending} />
        </div>
        {working ? (
          <p className="text-muted">
            The assistant is working on the last request. Ask again once it finishes, or stop it.
          </p>
        ) : null}
      </form>
    </section>
  );
}
