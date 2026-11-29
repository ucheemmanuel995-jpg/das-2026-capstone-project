// Password hashing and signed tokens, tested directly (no server).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { hashPassword, verifyPassword } from '../src/lib/password.js';
import { signToken, verifyToken } from '../src/lib/token.js';

const secret = 'unit-test-secret-unit-test-secret-0123';
const COST = 2 ** 10;

describe('password hashing', () => {
  it('never stores the password and gives a different hash each time (random salt)', async () => {
    const a = await hashPassword('correct-horse-1', { cost: COST });
    const b = await hashPassword('correct-horse-1', { cost: COST });
    assert.match(a, /^scrypt\$/);
    assert.ok(!a.includes('correct-horse-1'));
    assert.notEqual(a, b);
  });

  it('accepts the right password and rejects wrong, empty and non-text ones', async () => {
    const stored = await hashPassword('correct-horse-1', { cost: COST });
    assert.equal(await verifyPassword('correct-horse-1', stored), true);
    for (const wrong of ['correct-horse-2', '', 'Correct-horse-1', null, undefined, 42]) {
      assert.equal(await verifyPassword(wrong, stored), false);
    }
  });

  it('treats a damaged or unknown stored hash as "no match", not as a crash', async () => {
    for (const stored of ['', 'plain', 'scrypt$1$2', null, undefined, 'md5$x$y$z$a$b']) {
      assert.equal(await verifyPassword('anything', stored), false);
    }
  });
});

describe('signed tokens', () => {
  const now = () => Date.UTC(2026, 10, 20, 12, 0, 0);

  it('round-trips the claims and adds issue and expiry times', () => {
    const token = signToken({ sub: 'u1', role: 'attendee' }, { secret, ttlSeconds: 60, now });
    const claims = verifyToken(token, { secret, now });
    assert.equal(claims.sub, 'u1');
    assert.equal(claims.exp - claims.iat, 60);
  });

  it('rejects an expired token, using an injected clock', () => {
    const token = signToken({ sub: 'u1' }, { secret, ttlSeconds: 60, now });
    assert.throws(() => verifyToken(token, { secret, now: () => now() + 61_000 }), { code: 'UNAUTHENTICATED' });
    assert.doesNotThrow(() => verifyToken(token, { secret, now: () => now() + 59_000 }));
  });

  it('rejects a changed payload, a wrong secret, garbage and non-text', () => {
    const token = signToken({ sub: 'u1', role: 'attendee' }, { secret, ttlSeconds: 60, now });
    const [h, p, s] = token.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ sub: 'u1', role: 'organizer', exp: 9_999_999_999 })).toString('base64url');
    const cases = [
      `${h}.${forgedPayload}.${s}`,
      token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA'),
      'a.b', 'a.b.c', '', 'x'.repeat(5000), null, undefined, 123,
    ];
    for (const bad of cases) assert.throws(() => verifyToken(bad, { secret, now }), { code: 'UNAUTHENTICATED' });
    assert.throws(() => verifyToken(token, { secret: 'another-secret-another-secret-0123456', now }), { code: 'UNAUTHENTICATED' });
  });

  it('refuses alg "none" and any algorithm other than HS256, even with a valid HMAC', () => {
    const payload = Buffer.from(JSON.stringify({ sub: 'u1', exp: 9_999_999_999 })).toString('base64url');
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    assert.throws(() => verifyToken(`${none}.${payload}.`, { secret, now }), { code: 'UNAUTHENTICATED' });
    const hs512 = Buffer.from(JSON.stringify({ alg: 'HS512', typ: 'JWT' })).toString('base64url');
    const signature = createHmac('sha256', secret).update(`${hs512}.${payload}`).digest('base64url');
    assert.throws(() => verifyToken(`${hs512}.${payload}.${signature}`, { secret, now }), { code: 'UNAUTHENTICATED' });
  });

  it('gives every failure the same message, so the client learns nothing about why', () => {
    const token = signToken({ sub: 'u1' }, { secret, ttlSeconds: 1, now });
    const messages = new Set();
    for (const bad of ['garbage', token + 'x', token]) {
      try {
        verifyToken(bad, { secret, now: () => now() + 5_000 });
      } catch (error) {
        messages.add(error.message);
      }
    }
    assert.equal(messages.size, 1);
  });

  it('refuses a weak secret', () => {
    assert.throws(() => signToken({ sub: 'u' }, { secret: 'short', ttlSeconds: 60 }), /at least 32/);
  });
});
