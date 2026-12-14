import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import { useRegister } from '../auth/session.ts';
import { validateRegister, type FieldErrors } from '../auth/validation.ts';
import { AuthShell } from '../components/AuthShell.tsx';
import { FormAlert } from '../components/FormAlert.tsx';
import { SlowNotice } from '../components/SlowNotice.tsx';
import { TextField } from '../components/TextField.tsx';
import { primaryButton, textLink } from '../lib/ui.ts';
import { useFocusFirstError } from '../lib/useFocusFirstError.ts';

type Field = 'displayName' | 'email' | 'password';
const FIELDS: readonly Field[] = ['displayName', 'email', 'password'];

export function RegisterPage() {
  const [searchParams] = useSearchParams();
  const next = searchParams.get('next');
  const register = useRegister();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const { formRef, requestFocus } = useFocusFirstError();

  function showServerError(error: Error) {
    if (error instanceof ApiError && error.code === 'EMAIL_TAKEN') {
      setErrors({ email: error.message });
      requestFocus();
      return;
    }
    const fromServer = error instanceof ApiError ? error.fieldErrors() : {};
    const fields: FieldErrors<Field> = {};
    for (const field of FIELDS) if (fromServer[field]) fields[field] = fromServer[field];
    if (Object.keys(fields).length > 0) {
      setErrors(fields);
      requestFocus();
    } else {
      setFormError(error.message);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (register.isPending) return;
    const found = validateRegister({ displayName, email, password });
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      requestFocus();
      return;
    }
    // On success the session is set and PublicOnly sends the person on to ?next=.
    register.mutate(
      { displayName: displayName.trim(), email: email.trim(), password },
      { onError: showServerError },
    );
  }

  const loginHref = next ? `/login?next=${encodeURIComponent(next)}` : '/login';

  return (
    <AuthShell>
      <title>Create your account | Tripwise</title>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Create your account</h1>
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      <form ref={formRef} noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <TextField
          label="Your name"
          hint="Your group sees this name."
          name="displayName"
          autoComplete="name"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          error={errors.displayName}
        />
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
          hint="At least 15 characters. A short sentence you'll remember works well."
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={errors.password}
        />
        <div className="flex flex-col items-start gap-2">
          <button type="submit" className={primaryButton} disabled={register.isPending}>
            {register.isPending ? 'Creating account…' : 'Create account'}
          </button>
          <SlowNotice pending={register.isPending} />
        </div>
      </form>
      <p>
        Already have an account?{' '}
        <Link to={loginHref} className={textLink}>
          Sign in
        </Link>
      </p>
    </AuthShell>
  );
}
