// Build 9: signed ticket codes, staff check-in, forged and repeated scans, rate limiting, security headers.
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createFakeClock } from '../src/lib/clock.js';
import { signTicket, verifyTicket } from '../src/lib/ticketToken.js';
import { createRateLimiter } from '../src/lib/rateLimit.js';
import { CONTENT_SECURITY_POLICY } from '../src/http/securityHeaders.js';
import { createApplication } from '../src/compose.js';
import { TEST_SECRET, TEST_TICKET_SECRET, startTestApp } from './helpers/apiHarness.js';
import { backends } from './helpers/repositoryFactories.js';

const secret = 'unit-ticket-secret-unit-ticket-secret-01';
const error = (response, status, code) => {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.error.code, code);
};

describe('ticket tokens', () => {
  it('round-trips the reference and says when it was issued', () => {
    const code = signTicket('ABCD2345', { secret, now: () => 1_795_900_000_000 });
    assert.deepEqual(verifyTicket(code, { secret }), { reference: 'ABCD2345', issuedAt: 1_795_900_000 });
  });

  it('holds only the reference and the issue time: no name, email or amount', () => {
    const code = signTicket('ABCD2345', { secret });
    const payload = JSON.parse(Buffer.from(code.split('.')[1], 'base64url').toString());
    assert.deepEqual(Object.keys(payload).sort(), ['iat', 'r']);
    assert.ok(code.length < 120, 'short enough for a small QR code');
  });

  it('rejects edited, made-up, re-signed-with-another-secret and malformed codes (INVALID_TICKET)', () => {
    const code = signTicket('ABCD2345', { secret });
    const [v, payload, signature] = code.split('.');
    const other = (ref) => Buffer.from(JSON.stringify({ r: ref, iat: 1 })).toString('base64url');
    const cases = [
      `${v}.${other('ZZZZ9999')}.${signature}`, // payload edited, old signature
      `${v}.${payload}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`, // signature edited
      signTicket('ABCD2345', { secret: 'another-ticket-secret-another-secret-9' }), // signed with a different secret
      `${v}.${payload}.`, `${v}.${payload}`, 'v2.' + payload + '.' + signature, '', 'not a code', '....', 'x'.repeat(2000), null, undefined, 42, {},
      `${v}.${other('lower')}.${createHmac('sha256', secret).update(`${v}.${other('lower')}`).digest('base64url')}`, // validly signed but not a reference
    ];
    for (const bad of cases) assert.throws(() => verifyTicket(bad, { secret }), { code: 'INVALID_TICKET' }, String(bad).slice(0, 40));
  });

  it('refuses a weak secret', () => {
    assert.throws(() => signTicket('A', { secret: 'short' }), /at least 32/);
    assert.throws(() => verifyTicket('x', { secret: '' }), /at least 32/);
  });

  it('the ticket secret must differ from the login secret', () => {
    assert.throws(() => createApplication({ auth: { secret }, ticketSecret: secret }), /different from AUTH_SECRET/);
  });
});

describe('rate limiter', () => {
  it('allows `limit` attempts per window, then RATE_LIMITED with a wait time, then resets', () => {
    const clock = createFakeClock('2026-12-01T10:00:00Z');
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000, clock });
    for (let i = 0; i < 3; i += 1) limiter.hit('1.1.1.1');
    assert.throws(() => limiter.hit('1.1.1.1'), (e) => e.code === 'RATE_LIMITED' && e.details.retryAfterSeconds === 60);
    assert.doesNotThrow(() => limiter.hit('2.2.2.2'), 'another address is not affected');
    clock.advance(59_000);
    assert.throws(() => limiter.hit('1.1.1.1'), (e) => e.details.retryAfterSeconds === 1);
    clock.advance(1_000);
    assert.doesNotThrow(() => limiter.hit('1.1.1.1'));
  });

  it('keeps its memory bounded', () => {
    const clock = createFakeClock('2026-12-01T10:00:00Z');
    const limiter = createRateLimiter({ limit: 1, windowMs: 1000, clock, maxKeys: 50 });
    for (let i = 0; i < 40; i += 1) limiter.hit(`ip-${i}`);
    clock.advance(2000);
    for (let i = 0; i < 40; i += 1) limiter.hit(`new-${i}`);
    assert.ok(limiter.size() <= 50 + 1);
  });
});

for (const [name, makeBackend] of backends) {
  describe(`check-in (${name} repository)`, () => {
    let app;
    let paid; // a paid booking of ada's
    let event;
    let tier;
    const scan = (user, code, eventId = event.id) => app.api('POST', '/api/checkin', { user, body: { code, eventId } });
    const bookAndPay = async (user, quantity = 1) => {
      const { body: { booking } } = await app.api('POST', '/api/bookings', { user, body: { tierId: tier.id, quantity } });
      return (await app.api('POST', `/api/bookings/${booking.reference}/pay`, { user, body: { paymentMethod: 'mock_success' } })).body.booking;
    };

    beforeEach(async () => {
      app = await startTestApp({ makeBackend, auth: { tokenTtlSeconds: 40 * 86_400 } }); // tests move the clock by days
      ({ event, tiers: [tier] } = await app.createPublishedEvent({ tiers: [{ name: 'General', priceCents: 5000, capacity: 5 }] }));
      paid = await bookAndPay('ada', 2);
    });
    afterEach(() => app.close());

    describe('the ticket code', () => {
      it('is given only for a PAID booking, and only to its owner', async () => {
        const { body: { booking: pending } } = await app.api('POST', '/api/bookings', { user: 'bayo', body: { tierId: tier.id, quantity: 1 } });
        assert.equal(pending.ticketCode, undefined);
        assert.ok(paid.ticketCode);
        assert.equal(verifyTicket(paid.ticketCode, { secret: TEST_TICKET_SECRET }).reference, paid.reference);
        error(await app.api('GET', `/api/bookings/${paid.reference}`, { user: 'bayo' }), 403, 'FORBIDDEN');
        assert.equal((await app.api('GET', `/api/bookings/${paid.reference}`, { user: 'ada' })).body.booking.ticketCode, paid.ticketCode);
      });

      it('is not valid for logins: the two secrets are separate', async () => {
        const { token } = await app.login('ada');
        error(await scan('staff-1', token), 400, 'INVALID_TICKET');
      });
    });

    describe('S14: staff scan a paid ticket', () => {
      it('admits it, records the time and who scanned, and shows what staff need (no personal data)', async () => {
        const response = await scan('staff-1', paid.ticketCode);
        assert.equal(response.status, 200, response.text);
        assert.equal(response.body.admitted, true);
        assert.equal(response.body.ticket.reference, paid.reference);
        assert.equal(response.body.ticket.quantity, 2);
        assert.equal(response.body.ticket.event.title, 'Lagos Tech Meetup');
        assert.equal(response.body.ticket.checkedInAt, app.clock.now().toISOString());
        assert.ok(!/ada|userId|email/i.test(response.text), 'no personal data is shown to staff');

        const stored = await app.repository.bookings.get(paid.id);
        assert.equal(stored.status, 'checked_in');
        assert.equal(stored.checkedInAt, app.clock.now().toISOString());
        assert.equal(stored.checkedInBy, (await app.login('staff-1')).user.id);
      });

      it('rejects a ticket for a DIFFERENT event (WRONG_EVENT) and does not admit it', async () => {
        const other = await app.createPublishedEvent({ title: 'Other Show' });
        const response = await scan('staff-1', paid.ticketCode, other.event.id);
        error(response, 409, 'WRONG_EVENT');
        assert.equal((await app.repository.bookings.get(paid.id)).status, 'paid');
      });

      it('only staff can scan: attendees and organizers get FORBIDDEN, nobody logged in gets 401', async () => {
        error(await scan('ada', paid.ticketCode), 403, 'FORBIDDEN');
        error(await scan('org-1', paid.ticketCode), 403, 'FORBIDDEN');
        error(await app.api('POST', '/api/checkin', { body: { code: paid.ticketCode } }), 401, 'UNAUTHENTICATED');
        assert.equal((await app.repository.bookings.get(paid.id)).status, 'paid');
      });

      it('an unpaid booking is not admitted (it has no code, and a made-up one is invalid)', async () => {
        const { body: { booking: pending } } = await app.api('POST', '/api/bookings', { user: 'bayo', body: { tierId: tier.id, quantity: 1 } });
        const code = signTicket(pending.reference, { secret: TEST_TICKET_SECRET }); // even if someone had a validly signed code
        error(await scan('staff-1', code), 409, 'TICKET_NOT_PAID');
      });

      it('validates the body', async () => {
        for (const body of [{}, { code: 5 }, { code: paid.ticketCode, extra: 1 }, { code: paid.ticketCode, eventId: '' }]) {
          const response = await app.api('POST', '/api/checkin', { user: 'staff-1', body });
          assert.ok([400].includes(response.status), response.text);
        }
      });
    });

    describe('S15: forged, repeated and cancelled', () => {
      it('an edited or made-up code is INVALID_TICKET', async () => {
        const [v, , signature] = paid.ticketCode.split('.');
        const forged = `${v}.${Buffer.from(JSON.stringify({ r: paid.reference, iat: 1 })).toString('base64url')}.${signature}`;
        for (const code of [forged, 'v1.abc.def', 'hello', paid.ticketCode.slice(0, -3) + 'AAA', paid.reference]) {
          error(await scan('staff-1', code), 400, 'INVALID_TICKET');
        }
        assert.equal((await app.repository.bookings.get(paid.id)).status, 'paid');
      });

      it('a code signed by us for a booking that does not exist is INVALID_TICKET', async () => {
        error(await scan('staff-1', signTicket('NOSUCH99', { secret: TEST_TICKET_SECRET })), 400, 'INVALID_TICKET');
      });

      it('a second scan is a DUPLICATE_SCAN that shows when the first one happened', async () => {
        await scan('staff-1', paid.ticketCode);
        const firstTime = app.clock.now().toISOString();
        app.clock.advance(5 * 60_000);
        const again = await scan('staff-2', paid.ticketCode);
        error(again, 409, 'DUPLICATE_SCAN');
        assert.equal(again.body.error.details.checkedInAt, firstTime);
        assert.ok(again.body.error.message.includes(firstTime));
        assert.equal((await app.repository.bookings.get(paid.id)).checkedInAt, firstTime, 'the first time is not overwritten');
      });

      it('a cancelled or refunded booking’s code is rejected, even though its signature is still genuine', async () => {
        const refunded = await bookAndPay('cleo', 1);
        const cancel = await app.api('POST', `/api/bookings/${refunded.reference}/cancel`, { user: 'cleo' });
        assert.equal(cancel.body.booking.status, 'refunded');
        error(await scan('staff-1', refunded.ticketCode), 409, 'TICKET_CANCELLED');

        app.clock.set('2026-12-04T12:00:00Z'); // under 2 days to the start: cancelled with no refund
        const noRefund = await bookAndPay('dayo', 1);
        assert.equal((await app.api('POST', `/api/bookings/${noRefund.reference}/cancel`, { user: 'dayo' })).body.booking.status, 'cancelled');
        error(await scan('staff-1', noRefund.ticketCode), 409, 'TICKET_CANCELLED');
      });

      it('a checked-in booking can no longer be cancelled or refunded', async () => {
        await scan('staff-1', paid.ticketCode);
        error(await app.api('POST', `/api/bookings/${paid.reference}/cancel`, { user: 'ada' }), 409, 'INVALID_TRANSITION');
      });

      it('TWO STAFF SCAN THE SAME CODE AT THE SAME MOMENT: exactly one is admitted', async () => {
        for (const name of ['staff-1', 'staff-2', 'staff-3']) await app.login(name); // sign up first, then scan together
        const results = await Promise.all(Array.from({ length: 10 }, (_, i) => scan(`staff-${(i % 3) + 1}`, paid.ticketCode)));
        const admitted = results.filter((r) => r.status === 200);
        assert.equal(admitted.length, 1, results.map((r) => r.status).join());
        assert.ok(results.filter((r) => r.status !== 200).every((r) => r.body.error.code === 'DUPLICATE_SCAN'));
        const stored = await app.repository.bookings.get(paid.id);
        assert.equal(stored.checkedInAt, admitted[0].body.ticket.checkedInAt);
      });

      it('the repository admits only a booking that is still paid (the atomic step itself)', async () => {
        const first = await app.repository.bookings.checkIn(paid.id, { checkedInAt: 't1', checkedInBy: 'a' });
        const second = await app.repository.bookings.checkIn(paid.id, { checkedInAt: 't2', checkedInBy: 'b' });
        assert.equal(first.checkedInAt, 't1');
        assert.equal(second, null);
        assert.equal(await app.repository.bookings.checkIn('missing', { checkedInAt: 't', checkedInBy: 'a' }), null);
      });
    });
  });
}

describe('HTTP hardening', () => {
  let app;
  beforeEach(async () => {
    app = await startTestApp({ rateLimits: { auth: { limit: 3, windowMs: 60_000 }, checkin: { limit: 2, windowMs: 60_000 } } });
  });
  afterEach(() => app.close());

  it('sends the security headers on pages, files, API answers and errors', async () => {
    const urls = ['/', '/index.html', '/js/api.js', '/css/styles.css', '/health', '/api/events', '/api/nothing', '/nope.html'];
    for (const url of urls) {
      const response = await fetch(`${app.baseUrl}${url}`);
      await response.arrayBuffer();
      assert.equal(response.headers.get('content-security-policy'), CONTENT_SECURITY_POLICY, url);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', url);
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer', url);
      assert.equal(response.headers.get('x-frame-options'), 'DENY', url);
    }
    assert.equal((await fetch(`${app.baseUrl}/api/events`)).headers.get('cache-control'), 'no-store');
  });

  it('the policy has no inline scripts or styles and no unsafe-* escapes', () => {
    assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(CONTENT_SECURITY_POLICY));
    assert.match(CONTENT_SECURITY_POLICY, /script-src 'self'(;|$)/);
    assert.match(CONTENT_SECURITY_POLICY, /frame-ancestors 'none'/);
  });

  it('no page of ours contains an inline script, inline handler or style attribute', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const pages = readdirSync(new URL('../public/', import.meta.url)).filter((f) => f.endsWith('.html'));
    assert.ok(pages.length >= 6);
    for (const page of pages) {
      const html = readFileSync(new URL(`../public/${page}`, import.meta.url), 'utf8');
      assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), `${page}: inline script`);
      assert.ok(!/\son\w+\s*=/i.test(html), `${page}: inline event handler`);
      assert.ok(!/\sstyle\s*=/i.test(html) && !/<style/i.test(html), `${page}: inline style`);
    }
  });

  it('limits login attempts per IP (429 + Retry-After), and counts failures too', async () => {
    const attempt = () => app.api('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'wrong-password-1' } });
    for (let i = 0; i < 3; i += 1) error(await attempt(), 401, 'INVALID_CREDENTIALS');
    const blocked = await attempt();
    error(blocked, 429, 'RATE_LIMITED');
    assert.equal(blocked.headers.get('retry-after'), '60');
    app.clock.advance(61_000);
    error(await attempt(), 401, 'INVALID_CREDENTIALS');
  });

  it('limits check-in attempts per IP', async () => {
    const attempt = () => app.api('POST', '/api/checkin', { user: 'staff-1', body: { code: 'v1.a.b' } });
    error(await attempt(), 400, 'INVALID_TICKET');
    error(await attempt(), 400, 'INVALID_TICKET');
    error(await attempt(), 429, 'RATE_LIMITED');
  });

  it('does not believe X-Forwarded-For unless a trusted proxy is configured', async () => {
    const attempt = (ip) => app.api('POST', '/api/auth/login', { headers: { 'x-forwarded-for': ip }, body: { email: 'x@example.com', password: 'wrong-password-1' } });
    for (let i = 0; i < 3; i += 1) await attempt(`9.9.9.${i}`); // a different "address" each time does not help
    error(await attempt('9.9.9.99'), 429, 'RATE_LIMITED');
  });
});
