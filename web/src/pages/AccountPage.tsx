import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client.ts';
import { useDeleteAccount, useSession } from '../auth/session.ts';
import { FormAlert } from '../components/FormAlert.tsx';
import { SlowNotice } from '../components/SlowNotice.tsx';
import { TextField } from '../components/TextField.tsx';
import { dangerButton, textLink } from '../lib/ui.ts';
import { useFocusFirstError } from '../lib/useFocusFirstError.ts';
import { useTrips } from '../trips/queries.ts';

/** The signed-in person's account: who they are, and deleting it (PLAN.md section 15, D72). */
export function AccountPage() {
  const user = useSession().data;
  return (
    <div className="flex max-w-prose flex-col gap-12">
      <title>Your account | Tripwise</title>
      <div className="flex flex-col gap-5">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Your account</h1>
        {user ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2">
            <dt className="font-semibold">Name</dt>
            <dd className="break-words">{user.displayName}</dd>
            <dt className="font-semibold">Email</dt>
            <dd className="break-words">{user.email}</dd>
          </dl>
        ) : null}
      </div>
      <DeleteAccountSection />
    </div>
  );
}

function DeleteAccountSection() {
  const remove = useDeleteAccount();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | null>(null);
  const { formRef, requestFocus } = useFocusFirstError();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (remove.isPending) return;
    setFormError(null);
    if (password === '') {
      setError('Enter your password.');
      requestFocus();
      return;
    }
    setError(undefined);
    // On success the session ends and the sign-in page says the account was deleted.
    remove.mutate(password, {
      onError: (failure) => {
        const wrong = failure instanceof ApiError && failure.code === 'INVALID_CREDENTIALS';
        const field = failure instanceof ApiError ? failure.fieldErrors().password : undefined;
        if (wrong || field) {
          setError(wrong ? 'That password is not right.' : field);
          requestFocus();
        } else {
          setFormError(failure.message);
        }
      },
    });
  }

  return (
    <section aria-labelledby="delete-account-heading" className="flex flex-col gap-4">
      <h2 id="delete-account-heading" className="text-2xl font-bold">
        Delete your account
      </h2>
      <p>Deleting your account is permanent. What happens:</p>
      <ul className="flex list-disc flex-col gap-2 pl-5 leading-relaxed">
        <li>You leave every trip you are in.</li>
        <li>
          Each trip you own passes to its longest-standing editor, or if it has none, its
          longest-standing viewer. A trip with no one else in it is deleted, with its plans.
        </li>
        <li>
          Your requests to the assistant are deleted. Plans, and the runs you started, stay with
          their trips.
        </li>
      </ul>
      <OwnedTrips />
      <form
        ref={formRef}
        noValidate
        onSubmit={onSubmit}
        aria-labelledby="delete-account-heading"
        className="flex flex-col gap-4 rounded-md border-2 border-danger bg-danger-wash p-4"
      >
        {formError ? <FormAlert>{formError}</FormAlert> : null}
        <TextField
          label="Password"
          hint="Enter it again to confirm it is you."
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={error}
        />
        <div className="flex flex-col items-start gap-2">
          <button type="submit" className={dangerButton} disabled={remove.isPending}>
            {remove.isPending ? 'Deleting…' : 'Delete my account'}
          </button>
          <SlowNotice pending={remove.isPending} />
        </div>
      </form>
    </section>
  );
}

/** The trips that will pass to someone else or be deleted, so nobody is surprised. */
function OwnedTrips() {
  const trips = useTrips();
  if (trips.isPending) return <p className="text-muted">Loading the trips you own…</p>;
  if (trips.isError) {
    return (
      <p className="text-muted">
        Couldn't load your trips to list the ones you own. They are on{' '}
        <Link to="/" className={textLink}>
          My trips
        </Link>
        .
      </p>
    );
  }
  const owned = trips.data.filter((trip) => trip.myRole === 'owner');
  if (owned.length === 0) return <p>You own no trips.</p>;
  return (
    <div className="flex flex-col gap-2">
      <p>You own these trips. Each one’s Group tab shows who is in it:</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {owned.map((trip) => (
          <li key={trip.id} className="break-words">
            <Link to={`/trips/${trip.id}/group`} className={textLink}>
              {trip.title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
