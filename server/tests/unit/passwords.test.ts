import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/auth/passwords.ts';
import { characterCount, findPasswordProblem } from '../../src/auth/passwordPolicy.ts';

describe('hashPassword and verifyPassword', () => {
  it('produces an Argon2id PHC string that verifies only the right password', async () => {
    const hash = await hashPassword('correct horse battery staple');

    expect(hash).toMatch(
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/,
    );
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
    expect(await verifyPassword('correct horse battery stapler', hash)).toBe(false);
  });

  it('salts every hash differently', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same password here'),
      hashPassword('same password here'),
    ]);

    expect(a).not.toBe(b);
  });

  it('treats composed and decomposed Unicode as the same password (NFC)', async () => {
    const composed = 'café au lait, s’il vous plaît';
    const decomposed = composed.normalize('NFD');
    expect(decomposed).not.toBe(composed);

    expect(await verifyPassword(decomposed, await hashPassword(composed))).toBe(true);
  });

  it('reads the cost parameters from the stored hash, so they can be raised later', async () => {
    // If verify used today's constants instead of the stored ones, this would still match.
    const hash = await hashPassword('parameters can change');
    const reparsed = hash.replace('m=19456,t=2', 'm=19456,t=3');

    expect(await verifyPassword('parameters can change', reparsed)).toBe(false);
  });

  it('throws on a corrupted stored hash instead of answering "wrong password"', async () => {
    await expect(verifyPassword('anything', 'not-a-hash')).rejects.toThrow(/PHC/);
  });
});

describe('password policy', () => {
  const context = { email: 'meera.kapoor@example.test', displayName: 'Meera Kapoor' };

  it('counts code points after NFC, not UTF-16 units', () => {
    expect(characterCount('🙂🙂🙂')).toBe(3); // 6 UTF-16 units
    expect(characterCount('é')).toBe(1); // e + combining accent = é
  });

  it.each([
    ['the email address', 'meera.kapoor@example.test'],
    ['the email local part, in another case', 'MEERA.KAPOOR'],
    ['the display name with spaces around it', '  Meera Kapoor  '],
    ['the app name repeated', 'tripwisetripwise'],
    ['one repeated character', 'aaaaaaaaaaaaaaaa'],
  ])('rejects %s', (_label, password) => {
    expect(findPasswordProblem(password, context)).toBeDefined();
  });

  it('accepts a long passphrase with no composition rules', () => {
    expect(findPasswordProblem('correct horse battery staple', context)).toBeUndefined();
    expect(findPasswordProblem('tripwise to the mountains', context)).toBeUndefined();
  });
});
