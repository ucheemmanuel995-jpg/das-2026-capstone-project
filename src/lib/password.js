// Password hashing with scrypt (built into node:crypto). A password is NEVER stored: only
//   scrypt$<N>$<r>$<p>$<salt>$<hash>
// A fresh random salt per password means two people with the same password get different hashes.
// The cost settings are stored in the hash, so they can be raised later without breaking old passwords.

import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);

const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const DEFAULT_COST = { N: 2 ** 15, r: 8, p: 1 }; // about 32 MiB and ~100 ms per hash
const MAX_N = 2 ** 17; // refuse absurd settings read from a damaged or hostile hash string

const maxmemFor = ({ N, r }) => 128 * N * r * 2 + 1024 * 1024;

async function derive(password, salt, { N, r, p }) {
  return scryptAsync(password.normalize('NFKC'), salt, KEY_LENGTH, { N, r, p, maxmem: maxmemFor({ N, r }) });
}

export async function hashPassword(password, { cost = DEFAULT_COST.N } = {}) {
  if (typeof password !== 'string' || password.length === 0) throw new TypeError('A password is required');
  const params = { ...DEFAULT_COST, N: cost };
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, params);
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

// Resolves to true or false, and never throws for a malformed stored hash (it is simply "wrong").
export async function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [scheme, n, r, p, saltText, hashText] = stored.split('$');
  if (scheme !== 'scrypt' || !hashText) return false;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  if (![params.N, params.r, params.p].every(Number.isInteger) || params.N < 2 || params.N > MAX_N || params.r < 1 || params.p < 1) return false;

  const expected = Buffer.from(hashText, 'base64url');
  let actual;
  try {
    actual = await derive(password, Buffer.from(saltText, 'base64url'), params);
  } catch {
    return false;
  }
  return expected.length === actual.length && timingSafeEqual(expected, actual); // constant-time comparison
}
