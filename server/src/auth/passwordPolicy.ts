/*
 * Password rules from NIST SP 800-63B-4 (2025), section 3.1.1:
 * - at least 15 characters when the password is the only authenticator (it is here);
 * - allow at least 64 characters (we allow 128, which bounds hashing work);
 * - no composition rules such as "must contain a digit";
 * - reject passwords from a blocklist, including context-specific words.
 *
 * Known gap: there is no list of breached passwords yet; only the context checks below
 * and trivially repetitive passwords are rejected. Recorded in docs/DECISIONS.md.
 */

export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 128;

/** Length in characters as a person counts them (Unicode code points, after NFC). */
export function characterCount(text: string): number {
  return [...text.normalize('NFC')].length;
}

export function findPasswordProblem(
  password: string,
  context: { email: string; displayName: string },
): string | undefined {
  const candidate = password.normalize('NFC').trim().toLowerCase();
  const email = context.email.trim().toLowerCase();
  const contextWords = [email, email.split('@')[0] ?? '', context.displayName.trim().toLowerCase()];

  if (contextWords.includes(candidate)) {
    return 'Password must not be your email address or name.';
  }
  if (candidate.includes('tripwise') && candidate.replaceAll('tripwise', '').length < 8) {
    return 'Password must not be built from the app name.';
  }
  if (new Set(candidate).size === 1) {
    return 'Password must not repeat a single character.';
  }
  return undefined;
}
