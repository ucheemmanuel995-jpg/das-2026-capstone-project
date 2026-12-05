// Build 8 on both repositories, with a clock the test moves by hand:
// refunds (S09), unpaid holds expiring (S10), the waitlist (S11) and timed offers (S12).
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServices } from '../src/compose.js';
import { createFakeClock, DAY, HOUR, MINUTE } from '../src/lib/clock.js';
import * as mockGateway from '../src/lib/mockPaymentGateway.js';
import { backends } from './helpers/repositoryFactories.js';

const HOLD = 10 * MINUTE;
const OFFER = 15 * MINUTE;
const STARTS = '2026-12-20T10:00:00.000Z';
const person = (id) => ({ id, role: 'attendee' });
const organizer = { id: 'org', role: 'organizer' };
const [ada, bayo, cleo, dayo] = ['ada', 'bayo', 'cleo', 'dayo'].map(person);

for (const [name, makeBackend] of backends) {
  describe(`Build 8 (${name} repository)`, () => {
    let backend;
    let clock;
    let s; // services
    let refunds;
    let tier;
    let event;

    async function setup({ capacity = 2, price = 5000, startsAt = STARTS } = {}) {
      const created = await s.eventService.createEvent(organizer, { title: 'Show', city: 'Lagos', venue: 'Hall', startsAt });
      event = created;
      tier = await s.eventService.addTier(organizer, created.id, { name: 'General', priceCents: price, capacity });
      await s.eventService.publishEvent(organizer, created.id);
    }
    const sold = async () => (await backend.repository.tiers.get(tier.id)).sold;
    const book = (actor, quantity = 1) => s.bookingService.bookTickets(actor, { tierId: tier.id, quantity });
    const bookAndPay = async (actor, quantity = 1) => {
      const booking = await book(actor, quantity);
      return s.bookingService.payBooking(actor, booking.reference);
    };
    const stored = (id) => backend.repository.bookings.get(id);
    const entry = (id) => backend.repository.waitlist.get(id);

    beforeEach(async () => {
      backend = await makeBackend();
      clock = createFakeClock('2026-12-01T10:00:00.000Z'); // the event is 19 days away
      refunds = [];
      const gateway = { charge: mockGateway.charge, refund: async (request) => { refunds.push(request); return mockGateway.refund(request); } };
      s = createServices({ repository: backend.repository, paymentGateway: gateway, clock, holdSeconds: HOLD / 1000, offerSeconds: OFFER / 1000 });
    });
    afterEach(() => backend.close());

    describe('S09: cancelling a paid booking', () => {
      const scenarios = [
        ['10 days before: 100% refunded', 10 * DAY, 'refunded', 100],
        ['exactly 7 days before: 100%', 7 * DAY, 'refunded', 100],
        ['6 days 23 hours before: 50%', 7 * DAY - HOUR, 'refunded', 50],
        ['3 days before: 50%', 3 * DAY, 'refunded', 50],
        ['exactly 2 days before: 50%', 2 * DAY, 'refunded', 50],
        ['1 day 23 hours before: nothing refunded', 2 * DAY - HOUR, 'cancelled', 0],
        ['1 day before: nothing refunded, but the seats are still released', DAY, 'cancelled', 0],
      ];
      for (const [label, untilStart, status, percent] of scenarios) {
        it(label, async () => {
          await setup({ capacity: 3 });
          const paid = await bookAndPay(ada, 2); // 2 x 5,000 = 10,000
          clock.set(new Date(Date.parse(STARTS) - untilStart));
          assert.equal(await sold(), 2);

          const result = await s.bookingService.cancelBooking(ada, paid.reference);
          assert.equal(result.status, status);
          assert.equal(result.refundCents ?? 0, percent * 100);
          assert.equal(await sold(), 0, 'the seats are released');
          if (percent > 0) {
            assert.equal(refunds.length, 1);
            assert.equal(refunds[0].amountCents, percent * 100);
            assert.equal(refunds[0].paymentId, paid.paymentId);
            assert.match(result.refundId, /^ref_/);
          } else {
            assert.equal(refunds.length, 0, 'the gateway is not asked to refund nothing');
          }
        });
      }

      it('shows the same amount in the preview that the cancel then refunds', async () => {
        await setup();
        const paid = await bookAndPay(ada, 1);
        clock.set(new Date(Date.parse(STARTS) - 3 * DAY));
        const preview = await s.bookingService.previewRefund(ada, paid.reference);
        assert.deepEqual(preview, { refundCents: 2500, percent: 50, amountCents: 5000 });
        assert.equal(await sold(), 1, 'a preview changes nothing');
        assert.equal((await s.bookingService.cancelBooking(ada, paid.reference)).refundCents, preview.refundCents);
      });

      it('refuses once the event has started (EVENT_STARTED) and changes nothing', async () => {
        await setup();
        const paid = await bookAndPay(ada);
        clock.set(new Date(STARTS));
        await assert.rejects(s.bookingService.cancelBooking(ada, paid.reference), { code: 'EVENT_STARTED' });
        await assert.rejects(s.bookingService.previewRefund(ada, paid.reference), { code: 'EVENT_STARTED' });
        assert.equal((await stored(paid.id)).status, 'paid');
        assert.equal(await sold(), 1);
        assert.equal(refunds.length, 0);
      });

      it('cancelling twice is rejected and the seats are NOT released a second time', async () => {
        await setup({ capacity: 3 });
        const mine = await bookAndPay(ada, 1);
        await bookAndPay(bayo, 1); // someone else's seat must stay held
        await s.bookingService.cancelBooking(ada, mine.reference);
        await assert.rejects(s.bookingService.cancelBooking(ada, mine.reference), { code: 'INVALID_TRANSITION' });
        assert.equal(await sold(), 1, "only Bayo's seat is still held");
        assert.equal(refunds.length, 1, 'refunded once');
      });

      it('two cancels at the same moment: one wins, one refund, one release', async () => {
        await setup({ capacity: 3 });
        const mine = await bookAndPay(ada, 2);
        await bookAndPay(bayo, 1);
        const results = await Promise.allSettled([
          s.bookingService.cancelBooking(ada, mine.reference),
          s.bookingService.cancelBooking(ada, mine.reference),
          s.bookingService.cancelBooking(ada, mine.reference),
        ]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.ok(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'INVALID_TRANSITION'));
        assert.equal(refunds.length, 1);
        assert.equal(await sold(), 1);
      });

      it('a refunded or already cancelled booking cannot be cancelled or previewed again', async () => {
        await setup();
        const paid = await bookAndPay(ada);
        await s.bookingService.cancelBooking(ada, paid.reference);
        await assert.rejects(s.bookingService.previewRefund(ada, paid.reference), { code: 'INVALID_TRANSITION' });
      });

      it('an unpaid booking cancels for nothing, even on the last day', async () => {
        await setup();
        const pending = await book(ada);
        clock.set(new Date(Date.parse(STARTS) - HOUR));
        const result = await s.bookingService.cancelBooking(ada, pending.reference);
        assert.equal(result.status, 'cancelled');
        assert.equal(refunds.length, 0);
        assert.equal(await sold(), 0);
      });

      it('only the owner can cancel or preview', async () => {
        await setup();
        const paid = await bookAndPay(ada);
        await assert.rejects(s.bookingService.cancelBooking(bayo, paid.reference), { code: 'FORBIDDEN' });
        await assert.rejects(s.bookingService.previewRefund(bayo, paid.reference), { code: 'FORBIDDEN' });
        assert.equal(refunds.length, 0);
      });
    });

    describe('S10: unpaid bookings expire', () => {
      it('a pending booking older than the hold is cancelled by the job and its seats released once', async () => {
        await setup({ capacity: 3 });
        const old = await book(ada, 2);
        assert.equal(old.expiresAt, new Date(clock.now().getTime() + HOLD).toISOString());
        clock.advance(HOLD);
        assert.deepEqual(await s.maintenance.run(), { expiredBookings: 1, expiredOffers: 0, offersMade: 0 });
        const after = await stored(old.id);
        assert.equal(after.status, 'cancelled');
        assert.equal(after.cancelReason, 'expired');
        assert.equal(await sold(), 0);

        assert.deepEqual(await s.maintenance.run(), { expiredBookings: 0, expiredOffers: 0, offersMade: 0 });
        assert.equal(await sold(), 0, 'a second run does not release them again');
      });

      it('leaves a booking alone until the very moment its hold ends', async () => {
        await setup();
        const fresh = await book(ada);
        clock.advance(HOLD - 1);
        assert.equal((await s.maintenance.run()).expiredBookings, 0);
        assert.equal((await stored(fresh.id)).status, 'pending');
        clock.advance(1);
        assert.equal((await s.maintenance.run()).expiredBookings, 1);
      });

      it('a paid booking is never touched by the job', async () => {
        await setup();
        const paid = await bookAndPay(ada);
        clock.advance(10 * HOLD);
        assert.equal((await s.maintenance.run()).expiredBookings, 0);
        assert.equal((await stored(paid.id)).status, 'paid');
        assert.equal(await sold(), 1);
      });

      it('paying an expired booking is BOOKING_EXPIRED, whether or not the job has run, and nothing is charged', async () => {
        await setup({ capacity: 3 });
        const first = await book(ada);
        const second = await book(bayo);
        clock.advance(HOLD);
        // Before the job has run: refused, and the hold is ended on the spot.
        await assert.rejects(s.bookingService.payBooking(ada, first.reference), { code: 'BOOKING_EXPIRED' });
        assert.equal((await stored(first.id)).status, 'cancelled');
        assert.equal(await sold(), 1);
        // After the job has run:
        await s.maintenance.run();
        await assert.rejects(s.bookingService.payBooking(bayo, second.reference), { code: 'BOOKING_EXPIRED' });
        await assert.rejects(s.bookingService.payBooking(ada, first.reference), { code: 'BOOKING_EXPIRED' });
        assert.equal(await sold(), 0, 'seats released once each');
      });

      it('a booking cancelled by the person (not expired) is still INVALID_TRANSITION when paid', async () => {
        await setup();
        const booking = await book(ada);
        await s.bookingService.cancelBooking(ada, booking.reference);
        await assert.rejects(s.bookingService.payBooking(ada, booking.reference), { code: 'INVALID_TRANSITION' });
      });

      it('the hold runs out WHILE the card is being charged: the charge is refunded and the seats are released once', async () => {
        await setup();
        const booking = await book(ada);
        const slowGateway = {
          charge: async (request) => {
            clock.advance(HOLD + 1); // time passes during the payment...
            await s.maintenance.run(); // ...and the job runs in the meantime
            return mockGateway.charge(request);
          },
          refund: async (request) => { refunds.push(request); return mockGateway.refund(request); },
        };
        const racing = createServices({ repository: backend.repository, paymentGateway: slowGateway, clock, holdSeconds: HOLD / 1000, offerSeconds: OFFER / 1000 });
        await assert.rejects(racing.bookingService.payBooking(ada, booking.reference), { code: 'BOOKING_EXPIRED' });
        assert.equal(refunds.length, 1, 'the money taken is given back');
        assert.equal(refunds[0].amountCents, 5000);
        assert.equal((await stored(booking.id)).status, 'cancelled');
        assert.equal(await sold(), 0);
      });

      it('two payments at the same moment: one wins and the other is refunded (no double charge)', async () => {
        await setup();
        const booking = await book(ada);
        const results = await Promise.allSettled([s.bookingService.payBooking(ada, booking.reference), s.bookingService.payBooking(ada, booking.reference)]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal(refunds.length, 1, 'the loser got its charge back');
        assert.equal((await stored(booking.id)).status, 'paid');
      });
    });

    describe('S11: joining the waitlist', () => {
      it('adds people at the end of the line, in order', async () => {
        await setup({ capacity: 1 });
        await bookAndPay(ada);
        const positions = [];
        for (const who of [bayo, cleo, dayo]) {
          positions.push((await s.waitlistService.join(who, { tierId: tier.id })).position);
        }
        assert.deepEqual(positions, [1, 2, 3]);
        assert.deepEqual((await s.waitlistService.listMine(cleo)).map((e) => e.position), [2]);
      });

      it('NOT_SOLD_OUT while the tier still has a seat', async () => {
        await setup({ capacity: 2 });
        await bookAndPay(ada);
        await assert.rejects(s.waitlistService.join(bayo, { tierId: tier.id }), { code: 'NOT_SOLD_OUT' });
        assert.deepEqual(await backend.repository.waitlist.listWaiting(tier.id), []);
      });

      it('ALREADY_ON_WAITLIST for a repeat, also when two requests race', async () => {
        await setup({ capacity: 1 });
        await bookAndPay(ada);
        await s.waitlistService.join(bayo, { tierId: tier.id });
        await assert.rejects(s.waitlistService.join(bayo, { tierId: tier.id }), { code: 'ALREADY_ON_WAITLIST' });
        const results = await Promise.allSettled([s.waitlistService.join(cleo, { tierId: tier.id }), s.waitlistService.join(cleo, { tierId: tier.id })]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.deepEqual(results.filter((r) => r.status === 'rejected').map((r) => r.reason.code), ['ALREADY_ON_WAITLIST']);
        assert.equal((await backend.repository.waitlist.listWaiting(tier.id)).length, 2);
      });

      it('validates input and the tier', async () => {
        await setup({ capacity: 1 });
        await assert.rejects(s.waitlistService.join(bayo, {}), { code: 'VALIDATION' });
        await assert.rejects(s.waitlistService.join(bayo, { tierId: tier.id, quantity: 3 }), { code: 'VALIDATION' });
        await assert.rejects(s.waitlistService.join(bayo, { tierId: 'nope' }), { code: 'NOT_FOUND' });
        await assert.rejects(s.waitlistService.join({ id: '', role: 'attendee' }, { tierId: tier.id }), { code: 'UNAUTHENTICATED' });
      });
    });

    describe('S12: offers, in order, for a limited time', () => {
      // capacity 1, Ada holds the seat, then Bayo, Cleo and Dayo queue up in that order.
      async function lineOfThree() {
        await setup({ capacity: 1 });
        const holder = await bookAndPay(ada);
        const entries = {};
        for (const who of [bayo, cleo, dayo]) entries[who.id] = await s.waitlistService.join(who, { tierId: tier.id });
        return { holder, entries };
      }

      it('a freed seat is offered to the FIRST person only, and held for them', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        assert.equal((await entry(entries.bayo.id)).status, 'offered');
        assert.equal((await entry(entries.cleo.id)).status, 'waiting');
        assert.equal((await entry(entries.dayo.id)).status, 'waiting');
        assert.equal(await sold(), 1, 'the seat is held for Bayo, not free');
        assert.equal((await entry(entries.bayo.id)).offerExpiresAt, new Date(clock.now().getTime() + OFFER).toISOString());
      });

      it('while the offer lasts nobody else can buy the seat (not even a stranger who is fast)', async () => {
        const { holder } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        await assert.rejects(book(person('stranger')), { code: 'SOLD_OUT' });
        await assert.rejects(s.waitlistService.join(person('stranger'), { tierId: tier.id }).then(() => book(person('stranger'))), { code: 'SOLD_OUT' });
        assert.equal(await sold(), 1);
      });

      it('accepting in time makes a pending booking at the tier price, with a fresh hold', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        clock.advance(OFFER - 1);
        const booking = await s.waitlistService.accept(bayo, entries.bayo.id);
        assert.equal(booking.status, 'pending');
        assert.equal(booking.amountCents, 5000);
        assert.equal(booking.expiresAt, new Date(clock.now().getTime() + HOLD).toISOString());
        assert.equal(await sold(), 1, 'no second seat is taken');
        assert.equal((await entry(entries.bayo.id)).status, 'accepted');
        assert.equal((await s.bookingService.payBooking(bayo, booking.reference)).status, 'paid');
      });

      it('an offer that is not accepted expires and the seat passes to the NEXT person (B, then C)', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        clock.advance(OFFER);
        assert.deepEqual(await s.maintenance.run(), { expiredBookings: 0, expiredOffers: 1, offersMade: 1 });
        assert.equal((await entry(entries.bayo.id)).status, 'expired');
        assert.equal((await entry(entries.cleo.id)).status, 'offered');
        assert.equal((await entry(entries.dayo.id)).status, 'waiting');
        assert.equal(await sold(), 1, 'still exactly one seat, now held for Cleo');

        clock.advance(OFFER);
        await s.maintenance.run();
        assert.equal((await entry(entries.cleo.id)).status, 'expired');
        assert.equal((await entry(entries.dayo.id)).status, 'offered');

        clock.advance(OFFER);
        await s.maintenance.run();
        assert.equal((await entry(entries.dayo.id)).status, 'expired');
        assert.equal(await sold(), 0, 'nobody left: the seat is free again');
        assert.equal((await book(person('stranger'))).status, 'pending');
      });

      it('accepting an expired offer is OFFER_EXPIRED, with or without the job having run', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        clock.advance(OFFER);
        // Job has NOT run: the accept itself ends the offer and passes the seat on.
        await assert.rejects(s.waitlistService.accept(bayo, entries.bayo.id), { code: 'OFFER_EXPIRED' });
        assert.equal((await entry(entries.cleo.id)).status, 'offered');
        assert.equal(await sold(), 1);
        // And again after the job has run:
        await s.maintenance.run();
        await assert.rejects(s.waitlistService.accept(bayo, entries.bayo.id), { code: 'OFFER_EXPIRED' });
        assert.equal(await sold(), 1, 'the seat is not released a second time');
      });

      it('an accepted booking that is never paid expires and the seat goes to the next person', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        const booking = await s.waitlistService.accept(bayo, entries.bayo.id);
        clock.advance(HOLD);
        await s.maintenance.run();
        assert.equal((await stored(booking.id)).status, 'cancelled');
        assert.equal((await entry(entries.cleo.id)).status, 'offered');
        assert.equal(await sold(), 1);
      });

      it('leaving with an open offer passes the seat on; leaving the line just removes you', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        await s.waitlistService.leave(cleo, entries.cleo.id); // still waiting: nothing is released
        assert.equal(await sold(), 1);
        await s.waitlistService.leave(bayo, entries.bayo.id); // holding the offer: it passes to Dayo (Cleo left)
        assert.equal((await entry(entries.dayo.id)).status, 'offered');
        assert.equal(await sold(), 1);
        await assert.rejects(s.waitlistService.leave(bayo, entries.bayo.id), { code: 'INVALID_STATE' });
      });

      it('only the person offered can accept, and only an offer can be accepted', async () => {
        const { holder, entries } = await lineOfThree();
        await assert.rejects(s.waitlistService.accept(bayo, entries.bayo.id), { code: 'INVALID_STATE' }); // no offer yet
        await s.bookingService.cancelBooking(ada, holder.reference);
        await assert.rejects(s.waitlistService.accept(cleo, entries.bayo.id), { code: 'FORBIDDEN' });
        await assert.rejects(s.waitlistService.accept(cleo, entries.cleo.id), { code: 'INVALID_STATE' }); // still waiting
        await assert.rejects(s.waitlistService.accept(bayo, 'nope'), { code: 'NOT_FOUND' });
        await s.waitlistService.accept(bayo, entries.bayo.id);
        await assert.rejects(s.waitlistService.accept(bayo, entries.bayo.id), { code: 'INVALID_STATE' }); // already accepted
        assert.equal(await sold(), 1);
      });

      it('accepting twice at the same moment makes ONE booking', async () => {
        const { holder, entries } = await lineOfThree();
        await s.bookingService.cancelBooking(ada, holder.reference);
        const results = await Promise.allSettled([s.waitlistService.accept(bayo, entries.bayo.id), s.waitlistService.accept(bayo, entries.bayo.id)]);
        assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal((await backend.repository.bookings.list((b) => b.userId === 'bayo')).length, 1);
        assert.equal(await sold(), 1);
      });

      it('several seats freed at once go to the first people in order', async () => {
        await setup({ capacity: 2 });
        const a = await bookAndPay(ada, 1);
        const b = await bookAndPay(bayo, 1);
        const waiting = [];
        for (const who of [cleo, dayo, person('eze')]) waiting.push(await s.waitlistService.join(who, { tierId: tier.id }));
        await Promise.all([s.bookingService.cancelBooking(ada, a.reference), s.bookingService.cancelBooking(bayo, b.reference)]);
        assert.deepEqual(await Promise.all(waiting.map(async (w) => (await entry(w.id)).status)), ['offered', 'offered', 'waiting']);
        assert.equal(await sold(), 2);
      });

      it('the job offers a free seat that nobody was told about (safety net), but never beyond capacity', async () => {
        await setup({ capacity: 1 });
        const holder = await bookAndPay(ada);
        const waiting = await s.waitlistService.join(bayo, { tierId: tier.id });
        // A seat is freed behind the service's back, as if the process had stopped before offering it.
        await backend.repository.bookings.cancelReleasingSeats(holder.id, { from: 'paid', to: 'cancelled' });
        assert.equal((await entry(waiting.id)).status, 'waiting');
        assert.equal((await s.maintenance.run()).offersMade, 1);
        assert.equal((await entry(waiting.id)).status, 'offered');
        assert.equal((await s.maintenance.run()).offersMade, 0);
        assert.equal(await sold(), 1);
      });
    });
  });
}
