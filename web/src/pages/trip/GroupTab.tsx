import type { Member } from '../../api/group.ts';
import type { Trip } from '../../api/trips.ts';
import { useSession } from '../../auth/session.ts';
import { PageError, PageLoading } from '../../components/PageStatus.tsx';
import { formatMoney } from '../../lib/money.ts';
import { useMembers } from '../../trips/groupQueries.ts';
import { INTEREST_LABELS, PACE_OPTIONS, ROLE_LABELS } from '../../trips/labels.ts';
import { useTripContext } from '../../trips/tripContext.ts';
import { DailySpendingSection } from './DailySpendingSection.tsx';
import { DeleteTripSection } from './DeleteTripSection.tsx';
import { InviteSection } from './InviteSection.tsx';
import { MyPreferencesForm } from './MyPreferencesForm.tsx';

/** Who is in the trip, what each person wants, and (for the owner) inviting more people. */
export function GroupTab() {
  const trip = useTripContext();
  const myId = useSession().data?.id;
  const members = useMembers(trip.id);
  const me = members.data?.find((member) => member.userId === myId);

  return (
    <div className="flex max-w-3xl flex-col gap-12">
      <title>{`Group | ${trip.title} | Tripwise`}</title>
      <section aria-labelledby="members-heading" className="flex flex-col gap-4">
        <h2 id="members-heading" className="text-xl font-bold">
          Members
        </h2>
        {members.isPending ? (
          <PageLoading label="Loading the members…" />
        ) : members.isError ? (
          <PageError
            level={2}
            title="Couldn't load the members"
            message={members.error.message}
            onRetry={() => void members.refetch()}
          />
        ) : (
          <MemberList members={members.data} myId={myId} trip={trip} />
        )}
      </section>

      {trip.myRole === 'owner' ? <InviteSection trip={trip} /> : null}

      {me ? <MyPreferencesForm key={me.userId} trip={trip} me={me} /> : null}

      <DailySpendingSection trip={trip} />

      {trip.myRole === 'owner' ? (
        <DeleteTripSection trip={trip} memberCount={members.data?.length} />
      ) : null}
    </div>
  );
}

/**
 * Everyone's pace and interests, which the group plans around. Other members' budget
 * amounts are not shown, only whether they entered one: friends may not want to share
 * them, and the plan only needs the lowest (D68).
 */
function MemberList({
  members,
  myId,
  trip,
}: {
  members: Member[];
  myId: string | undefined;
  trip: Trip;
}) {
  return (
    <ul className="divide-y divide-mist border-y border-mist">
      {members.map((member) => {
        const isMe = member.userId === myId;
        // The API sends only your own amount (D92).
        const budget = !member.hasBudget
          ? 'Not entered yet'
          : isMe && member.budgetPerPerson !== null
            ? formatMoney(member.budgetPerPerson, trip.currency)
            : 'Entered';
        const interests =
          member.interests.length === 0
            ? 'None chosen yet'
            : member.interests.map((interest) => INTEREST_LABELS[interest]).join(', ');
        return (
          <li key={member.userId} className="flex flex-col gap-1.5 py-4">
            <p>
              <span className="font-semibold">
                {member.displayName}
                {isMe ? ' (you)' : ''}
              </span>{' '}
              <span className="text-muted">{ROLE_LABELS[member.role]}</span>
            </p>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <div>
                <dt className="inline text-muted">Pace: </dt>
                <dd className="inline">{PACE_OPTIONS[member.pace].label}</dd>
              </div>
              <div>
                <dt className="inline text-muted">Interests: </dt>
                <dd className="inline">{interests}</dd>
              </div>
              <div>
                <dt className="inline text-muted">Budget: </dt>
                <dd className="inline">{budget}</dd>
              </div>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
