import { Link, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { PageError, PageLoading } from '../components/PageStatus.tsx';
import { formatDayCount, formatTripDates, tripLengthDays } from '../lib/tripDates.ts';
import { textLink } from '../lib/ui.ts';
import { useTrip } from '../trips/queries.ts';

/** One trip. For now its heading only; the plan, group and assistant tabs come next. */
export function TripPage() {
  const { tripId = '' } = useParams();
  const trip = useTrip(tripId);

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
    <div className="flex flex-col gap-2">
      <title>{`${title} | Tripwise`}</title>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{title}</h1>
      <p className="text-lg">{destination.name}</p>
      <p className="text-muted">
        {formatTripDates(startDate, endDate)}, {formatDayCount(tripLengthDays(startDate, endDate))}
      </p>
      {myRole === 'owner' ? null : <p className="text-muted">Joined as {myRole}</p>}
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
