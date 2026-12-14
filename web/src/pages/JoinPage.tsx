import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { useSession } from '../auth/session.ts';
import { FormAlert } from '../components/FormAlert.tsx';
import { PageError, PageLoading } from '../components/PageStatus.tsx';
import { SlowNotice } from '../components/SlowNotice.tsx';
import { formatTripDates } from '../lib/tripDates.ts';
import { primaryButton, textLink } from '../lib/ui.ts';
import { useAcceptInvite, useInvitePreview } from '../trips/groupQueries.ts';

const JOIN_AS = {
  viewer: 'As a viewer you can see the trip, set your own preferences and vote.',
  editor:
    'As an editor you can see the trip, set your own preferences, vote, ask the assistant ' +
    'for plans, and edit costs and notes.',
} as const;

/**
 * Where an invite link leads. Anyone can see which trip it is for; joining needs an
 * account, and is always a deliberate click, never automatic on opening the link.
 */
export function JoinPage() {
  const { token = '' } = useParams();
  const preview = useInvitePreview(token);
  const session = useSession();
  const accept = useAcceptInvite(token);
  const navigate = useNavigate();

  if (preview.isPending) return <PageLoading label="Loading the invite…" />;
  if (preview.isError) {
    const status = preview.error instanceof ApiError ? preview.error.status : 0;
    if (status === 404) {
      return (
        <InviteProblem
          title="This invite link doesn't work"
          text="Check that you copied the whole link, or ask the trip owner for a new one."
        />
      );
    }
    if (status === 410) {
      return (
        <InviteProblem
          title="This invite can no longer be used"
          text={`${preview.error.message} Ask the trip owner for a new link.`}
        />
      );
    }
    return (
      <PageError
        title="Couldn't load the invite"
        message={preview.error.message}
        onRetry={() => void preview.refetch()}
      />
    );
  }

  const { trip, role, invitedBy } = preview.data;
  const here = `/join/${encodeURIComponent(token)}`;
  const next = `next=${encodeURIComponent(here)}`;

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <title>Join a trip | Tripwise</title>
      <div className="flex flex-col gap-2">
        <p className="text-muted">{invitedBy} invited you to join</p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{trip.title}</h1>
        <p className="text-lg">{trip.destinationName}</p>
        <p className="text-muted">{formatTripDates(trip.startDate, trip.endDate)}</p>
      </div>
      <p>{JOIN_AS[role]}</p>
      {accept.isError ? <FormAlert>{accept.error.message}</FormAlert> : null}
      {session.data ? (
        <div className="flex flex-col items-start gap-2">
          <button
            type="button"
            className={primaryButton}
            disabled={accept.isPending}
            onClick={() =>
              accept.mutate(undefined, {
                onSuccess: (result) =>
                  void navigate(`/trips/${result.tripId}/group`, { replace: true }),
              })
            }
          >
            {accept.isPending ? 'Joining…' : 'Join trip'}
          </button>
          <SlowNotice pending={accept.isPending} />
        </div>
      ) : session.isPending ? null : (
        <div className="flex flex-col items-start gap-4">
          <Link to={`/login?${next}`} className={primaryButton}>
            Sign in to join
          </Link>
          <p>
            New to Tripwise?{' '}
            <Link to={`/register?${next}`} className={textLink}>
              Create an account
            </Link>
          </p>
        </div>
      )}
    </div>
  );
}

function InviteProblem({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex max-w-prose flex-col gap-3">
      <title>Invite not available | Tripwise</title>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
      <p>{text}</p>
    </div>
  );
}
