// S08: the last ticket is sold to exactly one person, however many ask at the same moment.
// Promise.all starts every request before any has finished, so their awaits interleave.
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as paymentGateway from '../src/lib/mockPaymentGateway.js';
import { createServices } from '../src/compose.js';
import { withNaiveSeatTaking } from '../scripts/lib/naiveSeatRepository.js';
import { startTestApp } from './helpers/apiHarness.js';
import { backends } from './helpers/repositoryFactories.js';

const actor = (id, role = 'attendee') => ({ id, role });
const organizer = { id: 'organizer', role: 'organizer' };

async function setup(repository, capacity) {
  const { eventService: events, bookingService: bookings } = createServices({ repository, paymentGateway });
  const event = await events.createEvent(organizer, { title: 'Last Ticket Show', city: 'Lagos', startsAt: '2026-12-31T20:00:00Z' });
  const tier = await events.addTier(organizer, event.id, { name: 'General', priceCents: 1000, capacity });
  await events.publishEvent(organizer, event.id);
  return { events, bookings, tier };
}

const codes = (results) => results.filter((r) => r.status === 'rejected').map((r) => r.reason.code);
const fulfilled = (results) => results.filter((r) => r.status === 'fulfilled');

for (const [name, makeBackend] of backends) {
  describe(`overselling (${name} repository)`, () => {
    let backend;
    beforeEach(async () => {
      backend = await makeBackend();
    });
    afterEach(() => backend.close());

    it('50 people book the last seat at once: exactly 1 succeeds, 49 get SOLD_OUT', async () => {
      const { bookings, tier } = await setup(backend.repository, 1);
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, (_, i) => bookings.bookTickets(actor(`buyer-${i}`), { tierId: tier.id, quantity: 1 })),
      );

      assert.equal(fulfilled(results).length, 1);
      assert.deepEqual(codes(results), Array(49).fill('SOLD_OUT'));
      const stored = await backend.repository.tiers.get(tier.id);
      assert.equal(stored.sold, 1);
      assert.ok(stored.sold <= stored.capacity);
      assert.equal((await backend.repository.bookings.list()).length, 1);
    });

    it('never sells more than the capacity when 50 people want 10 seats', async () => {
      const { bookings, tier } = await setup(backend.repository, 10);
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, (_, i) => bookings.bookTickets(actor(`buyer-${i}`), { tierId: tier.id, quantity: 1 })),
      );
      assert.equal(fulfilled(results).length, 10);
      assert.deepEqual(codes(results), Array(40).fill('SOLD_OUT'));
      assert.equal((await backend.repository.tiers.get(tier.id)).sold, 10);
    });

    it('counts tickets, not bookings: 20 people asking for 2 of 5 seats get 2 bookings', async () => {
      const { bookings, tier } = await setup(backend.repository, 5);
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) => bookings.bookTickets(actor(`buyer-${i}`), { tierId: tier.id, quantity: 2 })),
      );
      assert.equal(fulfilled(results).length, 2);
      assert.equal((await backend.repository.tiers.get(tier.id)).sold, 4);
    });

    it('over real HTTP: 50 simultaneous requests, one 201 and 49 409 SOLD_OUT', async () => {
      const app = await startTestApp({ makeBackend });
      try {
        const { tiers: [tier] } = await app.createPublishedEvent({ tiers: [{ name: 'GA', priceCents: 100, capacity: 1 }] });
        const responses = await Promise.all(
          Array.from({ length: 50 }, (_, i) =>
            app.api('POST', '/api/bookings', { user: `buyer-${i}`, body: { tierId: tier.id, quantity: 1 } })),
        );
        assert.equal(responses.filter((r) => r.status === 201).length, 1);
        assert.equal(responses.filter((r) => r.status === 409 && r.body.error.code === 'SOLD_OUT').length, 49);
        assert.equal((await app.repository.tiers.get(tier.id)).sold, 1);
      } finally {
        await app.close();
      }
    });

    it('releases the seats once when the same booking is cancelled twice at the same moment', async () => {
      const { bookings, tier } = await setup(backend.repository, 5);
      const mine = await bookings.bookTickets(actor('ada'), { tierId: tier.id, quantity: 2 });
      await bookings.bookTickets(actor('bayo'), { tierId: tier.id, quantity: 1 });

      const results = await Promise.allSettled([
        bookings.cancelBooking(actor('ada'), mine.reference),
        bookings.cancelBooking(actor('ada'), mine.reference),
      ]);
      assert.equal(fulfilled(results).length, 1);
      assert.deepEqual(codes(results), ['INVALID_TRANSITION']);
      assert.equal((await backend.repository.tiers.get(tier.id)).sold, 1, "only Bayo's seat is held, not -1 or 0");
    });

    it('marks a booking paid once when it is paid twice at the same moment', async () => {
      const { bookings, tier } = await setup(backend.repository, 5);
      const mine = await bookings.bookTickets(actor('ada'), { tierId: tier.id, quantity: 1 });
      const results = await Promise.allSettled([
        bookings.payBooking(actor('ada'), mine.reference),
        bookings.payBooking(actor('ada'), mine.reference),
      ]);
      assert.equal(fulfilled(results).length, 1);
      assert.deepEqual(codes(results), ['INVALID_TRANSITION']);
      assert.equal((await backend.repository.bookings.get(mine.id)).status, 'paid');
    });

    it('a cancel racing against a payment ends in one consistent state', async () => {
      const { bookings, tier } = await setup(backend.repository, 5);
      const mine = await bookings.bookTickets(actor('ada'), { tierId: tier.id, quantity: 2 });
      await Promise.allSettled([bookings.cancelBooking(actor('ada'), mine.reference), bookings.payBooking(actor('ada'), mine.reference)]);
      const final = await backend.repository.bookings.get(mine.id);
      const sold = (await backend.repository.tiers.get(tier.id)).sold;
      assert.ok(
        (final.status === 'cancelled' && sold === 0) || (final.status === 'paid' && sold === 2),
        `inconsistent: ${final.status} with ${sold} seats sold`,
      );
    });
  });
}

describe('the test really detects the bug (negative control)', () => {
  it('with seats taken by "read, check, write" 50 people DO get the one ticket', async () => {
    const backend = backends.find(([name]) => name === 'sqlite')[1]();
    try {
      const repository = withNaiveSeatTaking(backend.repository, backend.db);
      const { bookings, tier } = await setup(repository, 1);
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, (_, i) => bookings.bookTickets(actor(`buyer-${i}`), { tierId: tier.id, quantity: 1 })),
      );
      assert.ok(fulfilled(results).length > 1, 'the race must really happen for the real test to mean anything');
      assert.ok((await backend.repository.bookings.list()).length > 1, 'more bookings than seats');
      assert.equal((await backend.repository.tiers.get(tier.id)).sold, 1, 'the counter hides the problem');
    } finally {
      backend.close();
    }
  });
});
