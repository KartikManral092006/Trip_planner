/*
 * Checks run in the browser before a form is sent, with the same limits as the API
 * (server/src/routes/auth.ts, auth/passwordPolicy.ts). They only save a round trip: the
 * API checks everything again and has the last word, for example on a password that is
 * just the user's email address.
 */

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 128;
export const DISPLAY_NAME_MAX_LENGTH = 60;
export const EMAIL_MAX_LENGTH = 254;

/** Length as a person counts characters (code points after NFC), as the API counts it. */
export const characterCount = (text: string) => [...text.normalize('NFC')].length;

// Deliberately loose: something@something.something. The API's check is the real one.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type FieldErrors<Field extends string> = Partial<Record<Field, string>>;

function checkEmail(email: string): string | undefined {
  const value = email.trim();
  if (value === '') return 'Enter your email address.';
  if (value.length > EMAIL_MAX_LENGTH || !EMAIL_SHAPE.test(value)) {
    return 'Enter an email address like name@example.com.';
  }
  return undefined;
}

export function validateLogin(input: {
  email: string;
  password: string;
}): FieldErrors<'email' | 'password'> {
  const errors: FieldErrors<'email' | 'password'> = {};
  const email = checkEmail(input.email);
  if (email) errors.email = email;
  if (input.password === '') errors.password = 'Enter your password.';
  return errors;
}

export function validateRegister(input: {
  displayName: string;
  email: string;
  password: string;
}): FieldErrors<'displayName' | 'email' | 'password'> {
  const errors: FieldErrors<'displayName' | 'email' | 'password'> = {};
  const name = input.displayName.trim();
  if (name === '') errors.displayName = 'Enter the name your group will see.';
  else if (name.length > DISPLAY_NAME_MAX_LENGTH) {
    errors.displayName = `Use at most ${DISPLAY_NAME_MAX_LENGTH} characters.`;
  } else if (/\p{Cc}/u.test(name))
    errors.displayName = 'Use letters, numbers and punctuation only.';

  const email = checkEmail(input.email);
  if (email) errors.email = email;

  const length = characterCount(input.password);
  if (length < PASSWORD_MIN_LENGTH) {
    errors.password = `Use at least ${PASSWORD_MIN_LENGTH} characters (you have ${length}).`;
  } else if (length > PASSWORD_MAX_LENGTH) {
    errors.password = `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  }
  return errors;
}
