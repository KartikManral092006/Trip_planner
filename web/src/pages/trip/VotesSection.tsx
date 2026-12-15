import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { Proposal, ProposalOption } from '../../api/proposals.ts';
import type { Trip } from '../../api/trips.ts';
import { FormAlert } from '../../components/FormAlert.tsx';
import { PageError, PageLoading } from '../../components/PageStatus.tsx';
import { SlowNotice } from '../../components/SlowNotice.tsx';
import { primaryButton, quietButton, secondaryButton, textLink } from '../../lib/ui.ts';
import { PLAN_STATUS_LABELS } from '../../trips/planView.ts';
import { useCloseProposal, useProposals, useVote } from '../../trips/proposalQueries.ts';

/*
 * The group's votes (PLAN.md section 13, D77, D80). The assistant asks a question with 2 to
 * 4 options; every member votes and may change the vote until the owner closes it. Counts
 * are shown, never who chose what. A vote never accepts a plan: the owner does that on the
 * Plan tab.
 *
 * Questions, labels and details are the model's words: shown as text only.
 */

// Local time: when the person reading it would have seen the vote open.
const ASKED_AT = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function VotesSection({ trip }: { trip: Trip }) {
  const proposals = useProposals(trip.id);
  return (
    <section aria-labelledby="votes-heading" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="votes-heading" className="text-xl font-bold">
          Votes
        </h2>
        <p className="max-w-prose text-muted">
          Votes are counted, never shown by name. The owner closes a vote; it does not accept a
          plan.
        </p>
      </div>
      {proposals.isPending ? (
        <PageLoading label="Loading the votes…" />
      ) : proposals.isError ? (
        <PageError
          level={3}
          title="Couldn't load the votes"
          message={proposals.error.message}
          onRetry={() => void proposals.refetch()}
        />
      ) : proposals.data.length === 0 ? (
        <p className="max-w-prose">
          No votes yet. When the group has a real choice to make, the assistant can ask it here.
        </p>
      ) : (
        <ol className="flex flex-col gap-6">
          {proposals.data.map((proposal) => (
            <li key={proposal.id}>
              <ProposalCard trip={trip} proposal={proposal} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ProposalCard({ trip, proposal }: { trip: Trip; proposal: Proposal }) {
  const headingId = useId();
  const open = proposal.status === 'open';
  return (
    <article
      aria-labelledby={headingId}
      className={
        'flex flex-col gap-4 rounded-md border bg-white p-4 ' +
        (open ? 'border-l-4 border-marigold' : 'border-mist')
      }
    >
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-lg font-bold break-words">
          {proposal.question}
        </h3>
        <p className="text-sm text-muted">
          {open ? 'Open' : 'Closed'}. Asked{' '}
          <time dateTime={proposal.createdAt}>{ASKED_AT.format(new Date(proposal.createdAt))}</time>
          . {plural(proposal.votesCast, 'vote', 'votes')} from{' '}
          {plural(proposal.memberCount, 'member', 'members')}.
        </p>
      </div>
      {open ? (
        <OpenVote trip={trip} proposal={proposal} />
      ) : (
        <ClosedVote trip={trip} proposal={proposal} />
      )}
    </article>
  );
}

/** The bar is a picture of the count beside it, so screen readers skip it. */
function CountBar({ votes, of }: { votes: number; of: number }) {
  const share = of === 0 ? 0 : Math.min(1, votes / of);
  return (
    <span aria-hidden="true" className="block h-1.5 w-full max-w-48 rounded-full bg-mist">
      <span
        className="block h-full rounded-full bg-marigold"
        style={{ width: `${Math.round(share * 100)}%` }}
      />
    </span>
  );
}

/** What else an option says: the assistant's details and, for a plan, a link to it. */
function OptionMore({ trip, option, id }: { trip: Trip; option: ProposalOption; id: string }) {
  if (option.details === null && option.plan === null) return null;
  return (
    <div id={id} className="flex flex-col gap-1 text-sm">
      {option.details === null ? null : (
        <p className="break-words whitespace-pre-line">{option.details}</p>
      )}
      {option.plan === null ? null : (
        <p>
          <Link to={`/trips/${trip.id}?version=${option.plan.versionNo}`} className={textLink}>
            See plan version {option.plan.versionNo}
          </Link>{' '}
          <span className="text-muted">
            ({PLAN_STATUS_LABELS[option.plan.status].toLowerCase()})
          </span>
        </p>
      )}
    </div>
  );
}

function OpenVote({ trip, proposal }: { trip: Trip; proposal: Proposal }) {
  const castVote = useVote(trip.id);
  const [choice, setChoice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const name = useId();
  const chosen = choice ?? proposal.myVote;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (castVote.isPending) return;
    setSaved(false);
    if (chosen === null) {
      setProblem('Choose an option first.');
      return;
    }
    setProblem(null);
    castVote.mutate(
      { proposalId: proposal.id, optionId: chosen },
      {
        onSuccess: () => {
          setChoice(null);
          setSaved(true);
        },
        onError: (error) => setProblem(error.message),
      },
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <form noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 font-semibold">
            {proposal.myVote === null ? 'Your choice' : 'Your choice (you can change it)'}
          </legend>
          {proposal.options.map((option) => {
            const id = `${name}-${option.id}`;
            const moreId = `${id}-more`;
            const hasMore = option.details !== null || option.plan !== null;
            return (
              <div key={option.id} className="flex flex-col gap-1.5">
                <div className="flex items-start gap-3">
                  <input
                    type="radio"
                    id={id}
                    name={name}
                    value={option.id}
                    checked={chosen === option.id}
                    onChange={() => {
                      setChoice(option.id);
                      setSaved(false);
                    }}
                    aria-describedby={hasMore ? moreId : undefined}
                    className="mt-1 size-5 shrink-0 accent-cobalt"
                  />
                  <label htmlFor={id} className="flex flex-col gap-0.5">
                    <span className="font-semibold break-words">{option.label}</span>{' '}
                    <span className="text-sm text-muted">
                      {plural(option.votes, 'vote', 'votes')}
                      {proposal.myVote === option.id ? ', including yours' : ''}
                    </span>
                  </label>
                </div>
                <div className="flex flex-col gap-1.5 pl-8">
                  <CountBar votes={option.votes} of={proposal.memberCount} />
                  <OptionMore trip={trip} option={option} id={moreId} />
                </div>
              </div>
            );
          })}
        </fieldset>
        {problem ? <FormAlert>{problem}</FormAlert> : null}
        <div className="flex flex-col items-start gap-2">
          <button type="submit" className={primaryButton} disabled={castVote.isPending}>
            {castVote.isPending ? 'Saving…' : proposal.myVote === null ? 'Vote' : 'Change my vote'}
          </button>
          <SlowNotice pending={castVote.isPending} />
        </div>
        {/* Always there, so screen readers hear it fill. */}
        <p role="status" className="font-semibold empty:-mt-4">
          {saved ? 'Your vote is saved.' : null}
        </p>
      </form>
      {trip.myRole === 'owner' ? <CloseVote trip={trip} proposal={proposal} /> : null}
    </div>
  );
}

/** Two steps, as for deleting a trip: closing cannot be undone. */
function CloseVote({ trip, proposal }: { trip: Trip; proposal: Proposal }) {
  const close = useCloseProposal(trip.id);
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
    close.reset();
    setAsking(open);
    setMoves((count) => count + 1);
  }

  if (!asking) {
    return (
      <button
        ref={openerRef}
        type="button"
        className={`${secondaryButton} self-start`}
        onClick={() => ask(true)}
      >
        Close the vote
      </button>
    );
  }
  const waiting = proposal.memberCount - proposal.votesCast;
  return (
    <div className="flex flex-col gap-3 rounded-md border-2 border-cobalt p-4">
      <p ref={questionRef} tabIndex={-1} className="font-semibold">
        Close this vote? No one can vote or change a vote after that.
        {waiting > 0 ? ` ${plural(waiting, 'member has', 'members have')} not voted yet.` : ''}
      </p>
      {close.isError ? <FormAlert>{close.error.message}</FormAlert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={primaryButton}
          disabled={close.isPending}
          onClick={() => close.mutate(proposal.id)}
        >
          {close.isPending ? 'Closing…' : 'Close the vote'}
        </button>
        <button
          type="button"
          className={quietButton}
          disabled={close.isPending}
          onClick={() => ask(false)}
        >
          Keep it open
        </button>
      </div>
      <SlowNotice pending={close.isPending} />
    </div>
  );
}

function resultOf(proposal: Proposal): string {
  const label = (optionId: string) =>
    proposal.options.find((option) => option.id === optionId)?.label ?? 'an option';
  const outcome = proposal.outcome;
  if (outcome === null || outcome.kind === 'no_votes') return 'Closed with no votes.';
  if (outcome.kind === 'winner') return `The group chose: ${label(outcome.optionId)}.`;
  return `A tie between ${outcome.optionIds.map(label).join(' and ')}: nothing was decided.`;
}

function ClosedVote({ trip, proposal }: { trip: Trip; proposal: Proposal }) {
  const outcome = proposal.outcome;
  const won = (option: ProposalOption) =>
    outcome?.kind === 'winner' && outcome.optionId === option.id;
  return (
    <div className="flex flex-col gap-3">
      <p className="font-semibold break-words">{resultOf(proposal)}</p>
      <ul className="flex flex-col gap-3">
        {proposal.options.map((option) => (
          <li key={option.id} className="flex flex-col gap-1">
            <p>
              <span className={'break-words ' + (won(option) ? 'font-bold' : 'font-semibold')}>
                {option.label}
              </span>{' '}
              <span className="text-sm text-muted">
                {plural(option.votes, 'vote', 'votes')}
                {proposal.myVote === option.id ? ', including yours' : ''}
              </span>
            </p>
            <CountBar votes={option.votes} of={proposal.memberCount} />
            <OptionMore trip={trip} option={option} id={`${proposal.id}-${option.id}-more`} />
          </li>
        ))}
      </ul>
    </div>
  );
}
