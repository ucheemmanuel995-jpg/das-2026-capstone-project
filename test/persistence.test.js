import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/compose.js';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';

describe('data survives a restart', () => {
  let directory;
  let file;
  before(() => {
    directory = mkdtempSync(join(tmpdir(), 'ticketing-test-'));
    file = join(directory, 'nested', 'ticketing.db'); // the folder does not exist yet: the connection must create it
  });
  after(() => rmSync(directory, { recursive: true, force: true }));

  // Starts a whole server on the file, runs `work(api)`, then shuts everything down (a "restart").
  async function session(work) {
    const repository = createSqliteRepository(openDatabase(file));
    const { server } = createApplication({
      repository,
      ticketSecret: 'persistence-ticket-secret-persistence-04',
      auth: { secret: 'persistence-test-secret-persistence-0123', passwordCost: 2 ** 10 },
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, path, { token, body } = {}) => {
      const response = await fetch(base + path, {
        method,
        headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body && { 'content-type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };
    // Each person signs up the first time and LOGS IN with their password after a restart,
    // so this also proves the password hashes were saved in the file.
    const tokens = new Map();
    const api = async (method, path, { user, body } = {}) => {
      if (user && !tokens.has(user)) {
        const credentials = { email: `${user}@example.com`, password: 'correct-horse-1' };
        const role = user.startsWith('org') ? 'organizer' : 'attendee';
        let session = await call('POST', '/api/auth/login', { body: credentials });
        if (session.status === 401) session = await call('POST', '/api/auth/signup', { body: { ...credentials, role } });
        assert.ok(session.body.token, `${user} could not sign in: ${JSON.stringify(session.body)}`);
        tokens.set(user, session.body.token);
      }
      return call(method, path, { token: tokens.get(user), body });
    };
    try {
      return await work(api);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      repository.close();
    }
  }

  it('keeps events, tiers, bookings, payments and seat counts after the server is stopped and started', async () => {
    const ids = await session(async (api) => {
      const event = (await api('POST', '/api/events', {
        user: 'org-1', body: { title: 'Lagos Tech Meetup', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' },
      })).body.event;
      const tier = (await api('POST', `/api/events/${event.id}/tiers`, {
        user: 'org-1', body: { name: 'General', priceCents: 5000, capacity: 3 },
      })).body.tier;
      await api('POST', `/api/events/${event.id}/publish`, { user: 'org-1' });
      const booking = (await api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 2 } })).body.booking;
      await api('POST', `/api/bookings/${booking.reference}/pay`, { user: 'ada' });
      return { event, tier, booking };
    });

    await session(async (api) => {
      const list = await api('GET', '/api/events');
      assert.equal(list.body.events.length, 1);
      assert.equal(list.body.events[0].id, ids.event.id);
      assert.equal(list.body.events[0].seatsLeft, 1, 'the 2 booked seats are still held');

      const booking = (await api('GET', `/api/bookings/${ids.booking.reference}`, { user: 'ada' })).body.booking;
      assert.equal(booking.status, 'paid');
      assert.match(booking.paymentId, /^pay_/);

      // and the rules still hold on the reloaded data
      assert.equal((await api('POST', '/api/bookings', { user: 'bayo', body: { tierId: ids.tier.id, quantity: 2 } })).body.error.code, 'SOLD_OUT');
      assert.equal((await api('POST', '/api/bookings', { user: 'bayo', body: { tierId: ids.tier.id, quantity: 1 } })).status, 201);
    });

    await session(async (api) => {
      assert.equal((await api('GET', '/api/events')).body.events[0].seatsLeft, 0);
    });
  });

  it('seed fills an empty database once and does nothing the second time', () => {
    const seedFile = join(directory, 'seeded.db');
    const run = () =>
      execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/seed.js'], {
        env: { ...process.env, DATABASE_PATH: seedFile }, encoding: 'utf8',
      });
    assert.match(run(), /Added "Lagos Tech Meetup"/);
    assert.match(run(), /already has events/);

    const repository = createSqliteRepository(openDatabase(seedFile));
    return repository.events.list().then(async (events) => {
      assert.equal(events.length, 3);
      assert.ok(events.every((event) => event.status === 'published' && event.tierIds.length > 0));
      repository.close();
    });
  });
});
