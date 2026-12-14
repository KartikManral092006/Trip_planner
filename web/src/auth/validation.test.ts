import { describe, expect, it } from 'vitest';
import { characterCount, validateLogin, validateRegister } from './validation.ts';

const good = {
  displayName: 'Alex Rivera',
  email: 'alex@example.com',
  password: 'blue kites over the ghats',
};

describe('characterCount', () => {
  it('counts characters as a person does, as the API does', () => {
    expect(characterCount('é')).toBe(1); // "é" typed as e + accent: one after NFC
    expect(characterCount('🏔️')).toBe(2); // mountain + variation selector: two code points
    expect(characterCount('🏔')).toBe(1); // one code point, though two UTF-16 units
  });
});

describe('validateLogin', () => {
  it('asks for both fields', () => {
    expect(validateLogin({ email: '', password: '' })).toEqual({
      email: 'Enter your email address.',
      password: 'Enter your password.',
    });
  });

  it('asks for an email address that looks like one', () => {
    expect(validateLogin({ email: 'alex', password: 'x' }).email).toBe(
      'Enter an email address like name@example.com.',
    );
  });

  it('accepts surrounding spaces in the email, which are removed before sending', () => {
    expect(validateLogin({ email: '  alex@example.com ', password: 'x' })).toEqual({});
  });

  it('does not apply the new-password rules to an existing password', () => {
    expect(validateLogin({ email: 'alex@example.com', password: 'short' })).toEqual({});
  });
});

describe('validateRegister', () => {
  it('accepts a good form', () => {
    expect(validateRegister(good)).toEqual({});
  });

  it('asks for every field', () => {
    expect(validateRegister({ displayName: '  ', email: '', password: '' })).toEqual({
      displayName: 'Enter the name your group will see.',
      email: 'Enter your email address.',
      password: 'Use at least 15 characters (you have 0).',
    });
  });

  it('says how long a short password is', () => {
    expect(validateRegister({ ...good, password: 'fourteen chars' }).password).toBe(
      'Use at least 15 characters (you have 14).',
    );
    expect(validateRegister({ ...good, password: 'fifteen chars!!' }).password).toBeUndefined();
  });

  it('counts the password in characters, not UTF-16 units', () => {
    // 14 emoji are 28 UTF-16 units but 14 characters: still too short.
    expect(validateRegister({ ...good, password: '🏔'.repeat(14) }).password).toBe(
      'Use at least 15 characters (you have 14).',
    );
  });

  it('limits the password to 128 characters', () => {
    expect(validateRegister({ ...good, password: 'a'.repeat(128) }).password).toBeUndefined();
    expect(validateRegister({ ...good, password: 'a'.repeat(129) }).password).toBe(
      'Use at most 128 characters.',
    );
  });

  it('limits the name to 60 characters after trimming', () => {
    expect(validateRegister({ ...good, displayName: ` ${'a'.repeat(60)} ` })).toEqual({});
    expect(validateRegister({ ...good, displayName: 'a'.repeat(61) }).displayName).toBe(
      'Use at most 60 characters.',
    );
  });

  it('refuses control characters in the name, as the API does', () => {
    expect(validateRegister({ ...good, displayName: 'Alex\u0007' }).displayName).toBe(
      'Use letters, numbers and punctuation only.',
    );
  });
});
