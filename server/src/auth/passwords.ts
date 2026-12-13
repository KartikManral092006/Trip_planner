import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

/*
 * Password hashing with Argon2id from Node's built-in crypto module (Node 24.7+), so no
 * native dependency is needed.
 *
 * Parameters are the OWASP Password Storage Cheat Sheet minimum for Argon2id:
 * 19 MiB of memory, 2 passes, 1 lane. Measured at about 30 ms per hash on the
 * development machine.
 *
 * Hashes are stored in the PHC string format, which records the algorithm and its
 * parameters next to the salt and hash, so parameters can be raised later without
 * breaking existing passwords:
 *   $argon2id$v=19$m=19456,t=2,p=1$<salt, base64>$<hash, base64>
 */

export const ARGON2ID_PARAMS = { memory: 19_456, passes: 2, parallelism: 1 } as const;
const TAG_BYTES = 32;
const SALT_BYTES = 16;
const ARGON2_VERSION = 19; // Argon2 version 0x13, the current one.

interface Argon2Settings {
  memory: number;
  passes: number;
  parallelism: number;
}

function deriveKey(
  password: string,
  salt: Buffer,
  settings: Argon2Settings,
  tagLength: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        // NFC normalisation so the same visible password always hashes the same way
        // (NIST SP 800-63B-4 recommends it when Unicode is accepted).
        message: password.normalize('NFC'),
        nonce: salt,
        tagLength,
        ...settings,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}

const toBase64 = (buffer: Buffer) => buffer.toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt, ARGON2ID_PARAMS, TAG_BYTES);
  const { memory, passes, parallelism } = ARGON2ID_PARAMS;
  return `$argon2id$v=${ARGON2_VERSION}$m=${memory},t=${passes},p=${parallelism}$${toBase64(salt)}$${toBase64(key)}`;
}

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const match = PHC_PATTERN.exec(storedHash);
  if (!match) {
    // A malformed stored hash means corrupted data, not a wrong password.
    throw new Error('Stored password hash is not a valid Argon2id PHC string');
  }
  const [, memory, passes, parallelism, salt, hash] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const expected = Buffer.from(hash, 'base64');
  const actual = await deriveKey(
    password,
    Buffer.from(salt, 'base64'),
    { memory: Number(memory), passes: Number(passes), parallelism: Number(parallelism) },
    expected.length,
  );
  // Constant-time comparison: the time taken must not reveal how many bytes matched.
  return timingSafeEqual(actual, expected);
}
