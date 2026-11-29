// Signed ticket codes (what the QR code contains).
//
//   v1.<payload>.<signature>        payload = base64url(JSON {"r": reference, "iat": seconds})
//   signature = base64url(HMAC-SHA256(secret, "v1." + payload))
//
// The payload holds ONLY the booking reference and the time the code was issued. No name, no email, no
// amount: anyone can read a QR code, so it must tell them nothing about the person.
// The secret is NOT the login-token secret (a leak of one must not forge the other) and has no default.
// A valid signature only proves WE made the code. Whether it still admits anyone (cancelled, already used,
// right event) is decided at scan time from the booking's current state, so a refund kills the code at once.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../domain/errors.js';

const PREFIX = 'v1';
const MAX_CODE_LENGTH = 300;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const REFERENCE = /^[A-Z0-9]{1,32}$/;

export function assertTicketSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('The ticket secret (TICKET_SECRET) must be at least 32 characters');
  }
}

const sign = (secret, text) => createHmac('sha256', secret).update(text).digest('base64url');
const invalid = () => new DomainError('INVALID_TICKET', 'This ticket code is not valid');

export function signTicket(reference, { secret, now = () => Date.now() }) {
  assertTicketSecret(secret);
  const payload = Buffer.from(JSON.stringify({ r: reference, iat: Math.floor(now() / 1000) })).toString('base64url');
  return `${PREFIX}.${payload}.${sign(secret, `${PREFIX}.${payload}`)}`;
}

// Returns { reference, issuedAt } or throws INVALID_TICKET. Every failure gives the same error.
export function verifyTicket(code, { secret }) {
  assertTicketSecret(secret);
  if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH) throw invalid();
  const parts = code.trim().split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX || !BASE64URL.test(parts[1]) || !BASE64URL.test(parts[2])) throw invalid();

  const expected = Buffer.from(sign(secret, `${PREFIX}.${parts[1]}`));
  const given = Buffer.from(parts[2]);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid(); // constant-time compare

  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (typeof payload?.r !== 'string' || !REFERENCE.test(payload.r) || !Number.isInteger(payload.iat)) throw invalid();
  return { reference: payload.r, issuedAt: payload.iat };
}
