// Signed login tokens: JWT with HS256 (HMAC-SHA256), built from node:crypto only.
//   base64url(header) . base64url(payload) . base64url(signature)
// Anyone can READ a token; nobody without the secret can change it without the signature breaking.
// So never put anything private in a token.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../domain/errors.js';

const MIN_SECRET_LENGTH = 32;

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

// One error, one message, for every kind of bad token: the client learns nothing about WHY.
const rejected = () => new DomainError('UNAUTHENTICATED', 'Please log in again');

export function assertSecret(secret, name = 'token secret') {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`The ${name} must be a string of at least ${MIN_SECRET_LENGTH} characters`);
  }
}

function sign(data, secret) {
  return createHmac('sha256', secret).update(data).digest();
}

export function signToken(claims, { secret, ttlSeconds, now = () => Date.now() }) {
  assertSecret(secret);
  if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) throw new TypeError('ttlSeconds must be a positive whole number');
  const issuedAt = Math.floor(now() / 1000);
  const data = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, iat: issuedAt, exp: issuedAt + ttlSeconds })}`;
  return `${data}.${sign(data, secret).toString('base64url')}`;
}

// Returns the claims, or throws UNAUTHENTICATED (missing, edited, wrong algorithm, expired...).
export function verifyToken(token, { secret, now = () => Date.now() }) {
  assertSecret(secret);
  if (typeof token !== 'string' || token.length > 4096) throw rejected();
  const parts = token.split('.');
  if (parts.length !== 3) throw rejected();
  const [headerText, payloadText, signatureText] = parts;

  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerText, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadText, 'base64url').toString('utf8'));
  } catch {
    throw rejected();
  }
  // Only HS256. Never trust the header to choose the algorithm: "none" and others are refused outright.
  if (header?.alg !== 'HS256') throw rejected();

  const expected = sign(`${headerText}.${payloadText}`, secret);
  const actual = Buffer.from(signatureText, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw rejected();

  if (typeof payload !== 'object' || payload === null) throw rejected();
  if (!Number.isInteger(payload.exp) || payload.exp <= Math.floor(now() / 1000)) throw rejected(); // expired
  if (typeof payload.sub !== 'string' || payload.sub === '') throw rejected();
  return payload;
}
