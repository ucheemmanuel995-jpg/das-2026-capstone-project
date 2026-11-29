// Build 7: signup, login, tokens, roles and ownership, through the real HTTP server, on both repositories.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { signToken } from '../src/lib/token.js';
import { startTestApp, TEST_SECRET } from './helpers/apiHarness.js';
import { backends } from './helpers/repositoryFactories.js';

const error = (response, status, code) => {
  assert.equal(response.status, status, response.text);
  assert.equal(response.body.error.code, code);
  assert.deepEqual(Object.keys(response.body.error).sort(), ['code', 'message']);
};
const creds = { email: 'ada@example.com', password: 'correct-horse-1' };

for (const [name, makeBackend] of backends) {
  describe(`auth (${name} repository)`, () => {
    let app;
    let clock;
    beforeEach(async () => {
      clock = { time: Date.UTC(2026, 10, 20, 12), now() { return new Date(this.time); } };
      app = await startTestApp({ makeBackend, auth: { clock, allowStaffSignup: false } });
    });
    afterEach(() => app.close());

    describe('signup', () => {
      it('creates an account, returns a token and NEVER returns or stores the password', async () => {
        const response = await app.api('POST', '/api/auth/signup', { body: { ...creds, name: 'Ada' } });
        assert.equal(response.status, 201);
        assert.equal(response.body.user.role, 'attendee');
        assert.equal(response.body.user.email, 'ada@example.com');
        assert.ok(response.body.token);
        assert.ok(!response.text.includes(creds.password));
        assert.ok(!response.text.includes('passwordHash'));

        const stored = await app.repository.users.getByEmail('ada@example.com');
        assert.match(stored.passwordHash, /^scrypt\$/);
        assert.ok(!JSON.stringify(stored).includes(creds.password));
      });

      it('rejects a duplicate email in any letter case with EMAIL_TAKEN (409)', async () => {
        await app.api('POST', '/api/auth/signup', { body: creds });
        error(await app.api('POST', '/api/auth/signup', { body: { ...creds, email: 'ADA@Example.com ' } }), 409, 'EMAIL_TAKEN');
      });

      it('validates email, password length, role and unknown fields', async () => {
        const bad = [
          { ...creds, email: 'nope' }, { ...creds, email: undefined }, { ...creds, email: 5 },
          { ...creds, password: 'short' }, { ...creds, password: 'x'.repeat(129) }, { ...creds, password: undefined },
          { ...creds, role: 'admin' }, { ...creds, name: '' }, { ...creds, isAdmin: true },
        ];
        for (const body of bad) error(await app.api('POST', '/api/auth/signup', { body }), 400, 'VALIDATION');
        assert.deepEqual(await app.repository.users.getByEmail('ada@example.com'), undefined);
      });

      it('does not let anyone sign up as staff unless the operator allows it', async () => {
        error(await app.api('POST', '/api/auth/signup', { body: { ...creds, role: 'staff' } }), 403, 'FORBIDDEN');
        const open = await startTestApp({ makeBackend, auth: { allowStaffSignup: true } });
        try {
          const response = await open.api('POST', '/api/auth/signup', { body: { ...creds, role: 'staff' } });
          assert.equal(response.body.user.role, 'staff');
        } finally {
          await open.close();
        }
      });
    });

    describe('login', () => {
      beforeEach(() => app.api('POST', '/api/auth/signup', { body: creds }));

      it('logs in with the right password', async () => {
        const response = await app.api('POST', '/api/auth/login', { body: { ...creds, email: 'ADA@example.com' } });
        assert.equal(response.status, 200);
        assert.equal(response.body.user.email, 'ada@example.com');
        const me = await app.api('GET', '/api/auth/me', { token: response.body.token });
        assert.equal(me.body.user.id, response.body.user.id);
      });

      it('gives the SAME answer for a wrong password and an unknown email', async () => {
        const wrongPassword = await app.api('POST', '/api/auth/login', { body: { ...creds, password: 'wrong-password-1' } });
        const unknownEmail = await app.api('POST', '/api/auth/login', { body: { email: 'nobody@example.com', password: 'wrong-password-1' } });
        error(wrongPassword, 401, 'INVALID_CREDENTIALS');
        error(unknownEmail, 401, 'INVALID_CREDENTIALS');
        assert.equal(wrongPassword.text, unknownEmail.text);
      });

      it('rejects malformed login bodies without crashing', async () => {
        for (const body of [{}, { email: 1, password: 2 }, { ...creds, extra: 1 }, { email: creds.email }]) {
          const response = await app.api('POST', '/api/auth/login', { body });
          assert.ok([400, 401].includes(response.status), response.text);
          assert.ok(response.body.error.code);
        }
      });
    });

    describe('tokens', () => {
      it('missing, malformed, wrongly-signed and expired tokens are all 401 UNAUTHENTICATED with one message', async () => {
        const { body: { token, user } } = await app.api('POST', '/api/auth/signup', { body: creds });
        const forged = signToken({ sub: user.id, role: 'organizer' }, { secret: 'another-secret-another-secret-0123456', ttlSeconds: 60 });
        const expired = signToken({ sub: user.id }, { secret: TEST_SECRET, ttlSeconds: 60, now: () => clock.time - 3_600_000 });
        const unknownUser = signToken({ sub: 'ghost' }, { secret: TEST_SECRET, ttlSeconds: 60, now: () => clock.time });

        const responses = [
          await app.api('GET', '/api/bookings'),
          await app.api('GET', '/api/bookings', { headers: { authorization: 'Basic abc' } }),
          await app.api('GET', '/api/bookings', { headers: { authorization: 'Bearer' } }),
          await app.api('GET', '/api/bookings', { token: 'a.b.c' }),
          await app.api('GET', '/api/bookings', { token: forged }),
          await app.api('GET', '/api/bookings', { token: expired }),
          await app.api('GET', '/api/bookings', { token: unknownUser }),
        ];
        for (const r of responses) error(r, 401, 'UNAUTHENTICATED');
        assert.equal((await app.api('GET', '/api/bookings', { token })).status, 200);
      });

      it('a token stops working after it expires (controlled clock)', async () => {
        const { body: { token } } = await app.api('POST', '/api/auth/signup', { body: creds });
        assert.equal((await app.api('GET', '/api/auth/me', { token })).status, 200);
        clock.time += 8 * 3600 * 1000 + 1000;
        error(await app.api('GET', '/api/auth/me', { token }), 401, 'UNAUTHENTICATED');
      });

      it('the old x-user-id header no longer identifies anyone', async () => {
        error(await app.api('POST', '/api/events', { headers: { 'x-user-id': 'org-1' }, body: { title: 'T', city: 'C', startsAt: '2026-12-05' } }), 401, 'UNAUTHENTICATED');
      });

      it('a role in the request body or token cannot raise privileges: the role is read from the database', async () => {
        const { body: { user } } = await app.api('POST', '/api/auth/signup', { body: creds });
        const claimsOrganizer = signToken({ sub: user.id, role: 'organizer' }, { secret: TEST_SECRET, ttlSeconds: 60, now: () => clock.time });
        error(await app.api('POST', '/api/events', { token: claimsOrganizer, body: { title: 'T', city: 'C', startsAt: '2026-12-05' } }), 403, 'FORBIDDEN');
      });
    });

    describe('roles', () => {
      it('only organizers create events, tiers and publish; attendees get 403', async () => {
        const body = { title: 'T', city: 'C', startsAt: '2026-12-05' };
        error(await app.api('POST', '/api/events', { user: 'ada', body }), 403, 'FORBIDDEN');
        const { event } = await app.createPublishedEvent();
        error(await app.api('POST', `/api/events/${event.id}/tiers`, { user: 'ada', body: { name: 'x', priceCents: 1, capacity: 1 } }), 403, 'FORBIDDEN');
        error(await app.api('POST', `/api/events/${event.id}/publish`, { user: 'ada' }), 403, 'FORBIDDEN');
        error(await app.api('POST', `/api/events/${event.id}/unpublish`, { user: 'ada' }), 403, 'FORBIDDEN');
        error(await app.api('GET', '/api/my/events', { user: 'ada' }), 403, 'FORBIDDEN');
      });

      it('another organizer cannot change an event they do not own', async () => {
        const { event } = await app.createPublishedEvent({ organizer: 'org-1' });
        error(await app.api('POST', `/api/events/${event.id}/tiers`, { user: 'org-2', body: { name: 'x', priceCents: 1, capacity: 1 } }), 403, 'FORBIDDEN');
        error(await app.api('POST', `/api/events/${event.id}/unpublish`, { user: 'org-2' }), 403, 'FORBIDDEN');
      });
    });

    describe('bookings are private', () => {
      let tier;
      let booking;
      beforeEach(async () => {
        ({ tiers: [tier] } = await app.createPublishedEvent());
        ({ body: { booking } } = await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 1 } }));
      });

      it('another attendee gets 403 on read, pay and cancel, and nothing changes', async () => {
        error(await app.api('GET', `/api/bookings/${booking.reference}`, { user: 'bayo' }), 403, 'FORBIDDEN');
        error(await app.api('POST', `/api/bookings/${booking.reference}/pay`, { user: 'bayo' }), 403, 'FORBIDDEN');
        error(await app.api('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'bayo' }), 403, 'FORBIDDEN');
        const stored = await app.repository.bookings.get(booking.id);
        assert.equal(stored.status, 'pending');
      });

      it('GET /api/bookings lists only my bookings, newest first, with the event details', async () => {
        await app.api('POST', '/api/bookings', { user: 'bayo', body: { tierId: tier.id, quantity: 1 } });
        const second = await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 1 } });
        const mine = await app.api('GET', '/api/bookings', { user: 'ada' });
        assert.equal(mine.body.bookings.length, 2);
        assert.ok(mine.body.bookings.every((b) => b.userId === (booking.userId)));
        assert.equal(mine.body.bookings[0].reference, second.body.booking.reference);
        assert.equal(mine.body.bookings[0].event.title, 'Lagos Tech Meetup');
        assert.deepEqual((await app.api('GET', '/api/bookings', { user: 'cleo' })).body.bookings, []);
      });
    });

    describe('events: read one, my events, unpublish', () => {
      it('a draft is visible only to its own organizer; everyone else gets 404', async () => {
        const created = await app.api('POST', '/api/events', { user: 'org-1', body: { title: 'Draft', city: 'Lagos', startsAt: '2026-12-05' } });
        const id = created.body.event.id;
        assert.equal((await app.api('GET', `/api/events/${id}`, { user: 'org-1' })).status, 200);
        error(await app.api('GET', `/api/events/${id}`), 404, 'NOT_FOUND');
        error(await app.api('GET', `/api/events/${id}`, { user: 'ada' }), 404, 'NOT_FOUND');
        error(await app.api('GET', `/api/events/${id}`, { user: 'org-2' }), 404, 'NOT_FOUND');
      });

      it('a published event is public and includes its tiers with seats left', async () => {
        const { event } = await app.createPublishedEvent();
        const response = await app.api('GET', `/api/events/${event.id}`);
        assert.equal(response.status, 200);
        assert.equal(response.body.event.tiers[0].seatsLeft, 3);
        error(await app.api('GET', '/api/events/nope'), 404, 'NOT_FOUND');
      });

      it('an organizer sees only their own events, drafts included', async () => {
        await app.createPublishedEvent({ organizer: 'org-1', title: 'Mine published' });
        await app.api('POST', '/api/events', { user: 'org-1', body: { title: 'Mine draft', city: 'Lagos', startsAt: '2026-12-05' } });
        await app.createPublishedEvent({ organizer: 'org-2', title: 'Theirs' });
        const mine = await app.api('GET', '/api/my/events', { user: 'org-1' });
        assert.deepEqual(mine.body.events.map((e) => e.title).sort(), ['Mine draft', 'Mine published']);
      });

      it('unpublish hides the event; with live bookings it is refused (proposed rule)', async () => {
        const { event, tiers } = await app.createPublishedEvent({ organizer: 'org-1' });
        const off = await app.api('POST', `/api/events/${event.id}/unpublish`, { user: 'org-1' });
        assert.equal(off.status, 200);
        assert.equal(off.body.event.status, 'draft');
        assert.deepEqual((await app.api('GET', '/api/events')).body.events, []);
        assert.equal((await app.api('POST', `/api/events/${event.id}/unpublish`, { user: 'org-1' })).status, 200, 'idempotent');

        await app.api('POST', `/api/events/${event.id}/publish`, { user: 'org-1' });
        await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tiers[0].id, quantity: 1 } });
        error(await app.api('POST', `/api/events/${event.id}/unpublish`, { user: 'org-1' }), 409, 'INVALID_STATE');
        assert.equal((await app.api('GET', '/api/events')).body.events.length, 1);
      });
    });

    it('every error is JSON in the same shape and never contains a stack trace', async () => {
      const responses = [
        await app.api('POST', '/api/auth/login', { rawBody: '{oops', headers: { 'content-type': 'application/json' } }),
        await app.api('GET', '/api/auth/me'),
        await app.api('GET', '/api/auth/me', { token: 'x.y.z' }),
      ];
      for (const r of responses) {
        assert.ok(r.body.error.code);
        assert.ok(!/\bat\s+\S+\s+\(|node:|\.js:\d+/.test(r.text), r.text);
      }
    });
  });
}
