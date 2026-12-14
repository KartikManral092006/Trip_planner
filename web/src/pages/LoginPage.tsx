import { useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { useLogin, type AccountDeletedNotice } from '../auth/session.ts';
import { validateLogin, type FieldErrors } from '../auth/validation.ts';
import { ArrivalNotice } from '../components/ArrivalNotice.tsx';
import { AuthShell } from '../components/AuthShell.tsx';
import { FormAlert } from '../components/FormAlert.tsx';
import { SlowNotice } from '../components/SlowNotice.tsx';
import { TextField } from '../components/TextField.tsx';
import { primaryButton, textLink } from '../lib/ui.ts';
import { useFocusFirstError } from '../lib/useFocusFirstError.ts';

type Field = 'email' | 'password';

export function LoginPage() {
  const [searchParams] = useSearchParams();
  const next = searchParams.get('next');
  const state = useLocation().state as Partial<AccountDeletedNotice> | null;
  const accountDeleted = state?.accountDeleted === true;
  const login = useLogin();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const { formRef, requestFocus } = useFocusFirstError();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (login.isPending) return;
    const found = validateLogin({ email, password });
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      requestFocus();
      return;
    }
    // On success the session is set and PublicOnly sends the person on to ?next=.
    login.mutate(
      { email: email.trim(), password },
      {
        onError: (error) => {
          const fields = error instanceof ApiError ? error.fieldErrors() : {};
          if (fields.email || fields.password) {
            setErrors({ email: fields.email, password: fields.password });
            requestFocus();
          } else {
            setFormError(error.message);
          }
        },
      },
    );
  }

  const registerHref = next ? `/register?next=${encodeURIComponent(next)}` : '/register';

  return (
    <AuthShell>
      <title>Sign in | Tripwise</title>
      {accountDeleted ? <ArrivalNotice>Your account was deleted.</ArrivalNotice> : null}
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Sign in</h1>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <TextField
          label="Email"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={errors.email}
        />
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={errors.password}
        />
        <div className="flex flex-col items-start gap-2">
          <button type="submit" className={primaryButton} disabled={login.isPending}>
            {login.isPending ? 'Signing in…' : 'Sign in'}
          </button>
          <SlowNotice pending={login.isPending} />
        </div>
      </form>
      <p>
        New to Tripwise?{' '}
        <Link to={registerHref} className={textLink}>
          Create an account
        </Link>
      </p>
    </AuthShell>
  );
}
