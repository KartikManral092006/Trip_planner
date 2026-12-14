import { Link, NavLink, Outlet, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { PageError, PageLoading } from '../components/PageStatus.tsx';
import { formatDayCount, formatTripDates, tripLengthDays } from '../lib/tripDates.ts';
import { textLink } from '../lib/ui.ts';
import { useTripEvents } from '../trips/liveUpdates.ts';
import { useTrip } from '../trips/queries.ts';
import type { TripOutletContext } from '../trips/tripContext.ts';

/** The tabs of a trip. Each has its own address, so Back and shared links work. */
const TABS = [
  { to: '', label: 'Plan', end: true },
  { to: 'group', label: 'Group', end: false },
  { to: 'assistant', label: 'Assistant', end: false },
] as const;

/**
 * One trip: its heading and tabs. The tab shown sets the page title. The page keeps the
 * trip's one stream of live updates open for every tab (PLAN.md section 13).
 */
export function TripPage() {
  const { tripId = '' } = useParams();
  const trip = useTrip(tripId);
  // Only once the trip loaded: the stream is for members, and a 404 means "not a member".
  const live = useTripEvents(tripId, trip.isSuccess);

  if (trip.isPending) return <PageLoading label="Loading the trip…" />;
  if (trip.isError) {
    // The API answers 404 both for a trip that does not exist and for one the person is
    // not a member of, so the page cannot (and should not) tell the two apart.
    if (trip.error instanceof ApiError && trip.error.status === 404) return <TripNotFound />;
    return (
      <PageError
        title="Couldn't load the trip"
        message={trip.error.message}
        onRetry={() => void trip.refetch()}
      />
    );
  }

  const { title, destination, startDate, endDate, myRole } = trip.data;
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
        <p className="text-lg">{destination.name}</p>
        <p className="text-muted">
          {formatTripDates(startDate, endDate)},{' '}
          {formatDayCount(tripLengthDays(startDate, endDate))}
        </p>
        {myRole === 'owner' ? null : <p className="text-muted">Joined as {myRole}</p>}
      </div>
      <nav aria-label="Trip">
        <ul className="flex border-b border-mist">
          {TABS.map((tab) => (
            <li key={tab.label}>
              <NavLink
                to={tab.to}
                end={tab.end}
                className={({ isActive }) =>
                  '-mb-px block border-b-4 px-4 py-3 font-semibold ' +
                  (isActive ? 'border-marigold text-ink' : 'border-transparent text-cobalt')
                }
              >
                {tab.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Outlet context={{ trip: trip.data, live } satisfies TripOutletContext} />
    </div>
  );
}

function TripNotFound() {
  return (
    <div className="flex max-w-prose flex-col gap-3">
      <title>Trip not found | Tripwise</title>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Trip not found</h1>
      <p>
        It may have been deleted, or you are not a member of it. To join a trip, open the invite
        link its owner shares.
      </p>
      <p>
        <Link to="/" className={textLink}>
          Go to My trips
        </Link>
      </p>
    </div>
  );
}
