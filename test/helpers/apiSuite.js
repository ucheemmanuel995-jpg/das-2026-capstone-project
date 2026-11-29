// API integration tests: every request goes over real HTTP to the real server.
// defineApiSuite() is called once per repository (memory and SQLite) by api.memory.test.js and api.sqlite.test.js.
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as mockPaymentGateway from '../../src/lib/mockPaymentGateway.js';
import { startTestApp } from './apiHarness.js';

function assertError(response, status, code) {
  assert.equal(response.status, status, response.text);
  assert.deepEqual(Object.keys(response.body), ['error']);
  assert.deepEqual(Object.keys(response.body.error), ['code', 'message']);
  assert.equal(response.body.error.code, code);
  assert.match(response.headers.get('content-type'), /^application\/json/);
}

export function defineApiSuite(name, makeBackend) {
describe(`REST API (${name} repository)`, () => {
  let app;
  // A fresh server and an empty in-memory repository for every test.
  beforeEach(async () => {
    app = await startTestApp({ makeBackend });
  });
  afterEach(async () => {
    await app.close();
  });

  describe('S02: creating events', () => {
    it('saves a valid event as a draft with a new id, hidden from the public list', async () => {
      const body = { title: 'Abuja Jazz Night', city: 'Abuja', venue: 'Jabi Lake', startsAt: '2026-12-05T17:00:00Z' };
      const first = await app.api('POST', '/api/events', { user: 'org-1', body });
      const second = await app.api('POST', '/api/events', { user: 'org-1', body });
      assert.equal(first.status, 201);
      assert.equal(first.body.event.status, 'draft');
      assert.equal(first.body.event.organizerId, (await app.login('org-1')).user.id);
      assert.notEqual(first.body.event.id, second.body.event.id);

      const list = await app.api('GET', '/api/events');
      assert.equal(list.status, 200);
      assert.deepEqual(list.body, { events: [] });
    });

    it('rejects a missing title, a missing city and bad dates with VALIDATION, and saves nothing', async () => {
      const valid = { title: 'T', city: 'C', venue: 'V', startsAt: '2026-12-05T17:00:00Z' };
      const bad = [
        { ...valid, title: undefined },
        { ...valid, title: '   ' },
        { ...valid, city: undefined },
        { ...valid, startsAt: 'not-a-date' },
        { ...valid, startsAt: undefined },
        { ...valid, startsAt: null },
        { ...valid, startsAt: 0 },
        { ...valid, title: 42 },
        { ...valid, venue: { x: 1 } },
      ];
      for (const body of bad) {
        assertError(await app.api('POST', '/api/events', { user: 'org-1', body }), 400, 'VALIDATION');
      }
      assert.deepEqual(await app.repository.events.list(), []);
    });

    it('does not let the caller choose the organizer, and needs a login', async () => {
      const body = { title: 'T', city: 'C', startsAt: '2026-12-05', organizerId: 'someone-else' };
      assertError(await app.api('POST', '/api/events', { user: 'org-1', body }), 400, 'VALIDATION');
      const clean = { title: 'T', city: 'C', startsAt: '2026-12-05' };
      assertError(await app.api('POST', '/api/events', { body: clean }), 401, 'UNAUTHENTICATED');
      assertError(await app.api('POST', '/api/events', { token: 'not.a.token', body: clean }), 401, 'UNAUTHENTICATED');
    });
  });

  describe('S03: ticket tiers', () => {
    let event;
    beforeEach(async () => {
      const created = await app.api('POST', '/api/events', {
        user: 'org-1',
        body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' },
      });
      event = created.body.event;
    });

    it('adds a tier with 0 sold and all seats left, price in whole cents', async () => {
      const response = await app.api('POST', `/api/events/${event.id}/tiers`, {
        user: 'org-1',
        body: { name: 'General', priceCents: 500000, capacity: 100 },
      });
      assert.equal(response.status, 201);
      assert.equal(response.body.tier.sold, 0);
      assert.equal(response.body.tier.seatsLeft, 100);
      assert.equal(response.body.tier.priceCents, 500000);
      assert.equal(response.body.tier.eventId, event.id);
    });

    it('rejects a price that is not whole cents, a capacity below 1, and a missing name', async () => {
      const bad = [
        { name: 'x', priceCents: 19.99, capacity: 5 },
        { name: 'x', priceCents: '100', capacity: 5 },
        { name: 'x', priceCents: -1, capacity: 5 },
        { name: 'x', priceCents: 100, capacity: 0 },
        { name: 'x', priceCents: 100, capacity: 1.5 },
        { name: '', priceCents: 100, capacity: 5 },
      ];
      for (const body of bad) {
        assertError(await app.api('POST', `/api/events/${event.id}/tiers`, { user: 'org-1', body }), 400, 'VALIDATION');
      }
      assert.deepEqual(await app.repository.tiers.list(), []);
      assert.deepEqual((await app.repository.events.get(event.id)).tierIds, []);
    });

    it('answers NOT_FOUND for an unknown event id', async () => {
      const response = await app.api('POST', '/api/events/nope/tiers', {
        user: 'org-1',
        body: { name: 'General', priceCents: 100, capacity: 5 },
      });
      assertError(response, 404, 'NOT_FOUND');
    });

    it("only lets the event's organizer add tiers", async () => {
      const response = await app.api('POST', `/api/events/${event.id}/tiers`, {
        user: 'intruder',
        body: { name: 'General', priceCents: 100, capacity: 5 },
      });
      assertError(response, 403, 'FORBIDDEN');
      assert.deepEqual(await app.repository.tiers.list(), []);
    });
  });

  describe('S04: publishing', () => {
    it('refuses to publish an event without tiers (INVALID_STATE) and keeps it hidden', async () => {
      const created = await app.api('POST', '/api/events', {
        user: 'org-1',
        body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05' },
      });
      const response = await app.api('POST', `/api/events/${created.body.event.id}/publish`, { user: 'org-1' });
      assertError(response, 409, 'INVALID_STATE');
      assert.equal((await app.repository.events.get(created.body.event.id)).status, 'draft');
      assert.deepEqual((await app.api('GET', '/api/events')).body.events, []);
    });

    it('publishes an event that has a tier, and it appears in the public list', async () => {
      const { event } = await app.createPublishedEvent();
      const list = await app.api('GET', '/api/events');
      assert.deepEqual(list.body.events.map((e) => e.id), [event.id]);
      assert.equal(list.body.events[0].status, 'published');
    });

    it('keeps a draft hidden while another event of the same organizer is published', async () => {
      const { event: published } = await app.createPublishedEvent({ title: 'Public' });
      await app.api('POST', '/api/events', {
        user: 'org-1',
        body: { title: 'Secret', city: 'Lagos', startsAt: '2026-12-05' },
      });
      const list = await app.api('GET', '/api/events');
      assert.deepEqual(list.body.events.map((e) => e.id), [published.id]);
    });

    it('answers NOT_FOUND for an unknown event and FORBIDDEN for someone else', async () => {
      assertError(await app.api('POST', '/api/events/nope/publish', { user: 'org-1' }), 404, 'NOT_FOUND');
      const created = await app.api('POST', '/api/events', {
        user: 'org-1',
        body: { title: 'T', city: 'Lagos', startsAt: '2026-12-05' },
      });
      const response = await app.api('POST', `/api/events/${created.body.event.id}/publish`, { user: 'intruder' });
      assertError(response, 403, 'FORBIDDEN');
    });
  });

  describe('S05: search, filter and sort', () => {
    let jazz;
    let tech;
    let rock;
    let sold;
    beforeEach(async () => {
      tech = (await app.createPublishedEvent({
        title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Yaba Hub', startsAt: '2026-12-05T17:00:00Z',
        tiers: [{ name: 'General', priceCents: 5000, capacity: 50 }, { name: 'VIP', priceCents: 20000, capacity: 5 }],
      })).event;
      jazz = (await app.createPublishedEvent({
        title: 'Abuja Jazz Night', city: 'Abuja', venue: 'Jabi Lake', startsAt: '2026-12-01T19:00:00Z',
        tiers: [{ name: 'General', priceCents: 3000, capacity: 20 }],
      })).event;
      rock = (await app.createPublishedEvent({
        title: 'Lagos Rock Fest', city: 'lagos', venue: 'Tafawa Balewa Square', startsAt: '2026-12-05T09:00:00Z',
        tiers: [{ name: 'General', priceCents: 8000, capacity: 200 }],
      })).event;
      const soldOut = await app.createPublishedEvent({
        title: 'Sold Out Show', city: 'Lagos', venue: 'Arena', startsAt: '2026-12-20T18:00:00Z',
        tiers: [{ name: 'General', priceCents: 1000, capacity: 1 }],
      });
      sold = soldOut.event;
      await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: soldOut.tiers[0].id, quantity: 1 } });
    });

    const ids = (response) => response.body.events.map((e) => e.id);

    it('ignores case when searching title or venue', async () => {
      assert.deepEqual(ids(await app.api('GET', '/api/events?q=JAZZ')), [jazz.id]);
      assert.deepEqual(ids(await app.api('GET', '/api/events?q=yaba')), [tech.id]);
    });

    it('filters by city exactly, ignoring case', async () => {
      const response = await app.api('GET', '/api/events?city=LAGOS');
      assert.deepEqual(ids(response).sort(), [tech.id, rock.id, sold.id].sort());
      assert.deepEqual(ids(await app.api('GET', '/api/events?city=Lag')), []);
    });

    it('filters by the cheapest tier', async () => {
      assert.deepEqual(ids(await app.api('GET', '/api/events?maxPriceCents=5000&sortBy=price')), [sold.id, jazz.id, tech.id]);
      assert.deepEqual(ids(await app.api('GET', '/api/events?maxPriceCents=999')), []);
    });

    it('includes both date bounds, and a date-only "to" covers the whole day', async () => {
      const wholeDay = await app.api('GET', '/api/events?from=2026-12-05&to=2026-12-05');
      assert.deepEqual(ids(wholeDay).sort(), [tech.id, rock.id].sort());
      const exact = await app.api('GET', '/api/events?from=2026-12-05T17:00:00Z&to=2026-12-05T17:00:00Z');
      assert.deepEqual(ids(exact), [tech.id]);
    });

    it('can show only events with seats left', async () => {
      const response = await app.api('GET', '/api/events?onlyAvailable=true');
      assert.equal(ids(response).includes(sold.id), false);
      assert.equal(response.body.events.length, 3);
      assert.equal((await app.api('GET', '/api/events?onlyAvailable=false')).body.events.length, 4);
    });

    it('sorts by date (then title), price (cheapest first) and availability (most seats first)', async () => {
      assert.deepEqual(ids(await app.api('GET', '/api/events')), [jazz.id, rock.id, tech.id, sold.id]); // default = date
      assert.deepEqual(ids(await app.api('GET', '/api/events?sortBy=date')), [jazz.id, rock.id, tech.id, sold.id]);
      assert.deepEqual(ids(await app.api('GET', '/api/events?sortBy=price')), [sold.id, jazz.id, tech.id, rock.id]);
      assert.deepEqual(ids(await app.api('GET', '/api/events?sortBy=availability')), [rock.id, tech.id, jazz.id, sold.id]);
    });

    it('lists tier ids and seats so an attendee can book', async () => {
      const response = await app.api('GET', '/api/events?q=jazz');
      const [item] = response.body.events;
      assert.equal(item.minPriceCents, 3000);
      assert.equal(item.seatsLeft, 20);
      assert.deepEqual(item.tiers.map((t) => [t.name, t.priceCents, t.seatsLeft]), [['General', 3000, 20]]);
      assert.equal(typeof item.tiers[0].id, 'string');
    });

    it('rejects bad search parameters with VALIDATION', async () => {
      const badQueries = [
        'from=nope', 'to=2026-13-45', 'maxPriceCents=12.5', 'maxPriceCents=-5', 'maxPriceCents=abc',
        'sortBy=popularity', 'onlyAvailable=yes', 'q=a&q=b', 'colour=red',
      ];
      for (const query of badQueries) {
        assertError(await app.api('GET', `/api/events?${query}`), 400, 'VALIDATION');
      }
    });

    it('treats empty parameters as "not given"', async () => {
      assert.equal((await app.api('GET', '/api/events?q=&city=&maxPriceCents=&sortBy=')).body.events.length, 4);
    });
  });

  describe('S06: booking', () => {
    let tier;
    beforeEach(async () => {
      ({ tiers: [tier] } = await app.createPublishedEvent({ tiers: [{ name: 'General', priceCents: 2500, capacity: 3 }] }));
    });
    const seatsLeft = async () => {
      const stored = await app.repository.tiers.get(tier.id);
      return stored.capacity - stored.sold;
    };
    const book = (user, quantity, tierId = tier.id) => app.api('POST', '/api/bookings', { user, body: { tierId, quantity } });

    it('creates a pending booking priced in whole cents and leaves 1 of 3 seats', async () => {
      const response = await book('ada', 2);
      assert.equal(response.status, 201);
      const { booking } = response.body;
      assert.equal(booking.status, 'pending');
      assert.equal(booking.quantity, 2);
      assert.equal(booking.amountCents, 5000);
      assert.equal(booking.userId, (await app.login('ada')).user.id);
      assert.match(booking.reference, /^[A-Z2-9]{8}$/);
      assert.equal(await seatsLeft(), 1);
      assert.equal((await app.api('GET', '/api/events')).body.events[0].seatsLeft, 1);
    });

    it('rejects more tickets than are left with SOLD_OUT and changes nothing', async () => {
      await book('ada', 2);
      assertError(await book('bayo', 2), 409, 'SOLD_OUT');
      assert.equal(await seatsLeft(), 1);
      assert.equal((await app.repository.bookings.list()).length, 1);
    });

    it('sells the last ticket once, then reports sold out', async () => {
      assert.equal((await book('ada', 3)).status, 201);
      assertError(await book('bayo', 1), 409, 'SOLD_OUT');
      assert.equal(await seatsLeft(), 0);
    });

    it('rejects quantities that are 0, negative, fractional, text, missing or over 10', async () => {
      for (const quantity of [0, -1, 1.5, 11, '2', null, undefined]) {
        assertError(await book('ada', quantity), 400, 'VALIDATION');
      }
      assert.equal(await seatsLeft(), 3);
      assert.deepEqual(await app.repository.bookings.list(), []);
    });

    it('rejects a missing tier id, an unknown tier and a draft event', async () => {
      assertError(await app.api('POST', '/api/bookings', { user: 'ada', body: { quantity: 1 } }), 400, 'VALIDATION');
      assertError(await book('ada', 1, 'nope'), 404, 'NOT_FOUND');

      const draft = await app.api('POST', '/api/events', {
        user: 'org-1',
        body: { title: 'D', city: 'Lagos', startsAt: '2026-12-05' },
      });
      const draftTier = await app.api('POST', `/api/events/${draft.body.event.id}/tiers`, {
        user: 'org-1',
        body: { name: 'General', priceCents: 100, capacity: 5 },
      });
      assertError(await book('ada', 1, draftTier.body.tier.id), 409, 'INVALID_STATE');
      assert.equal((await app.repository.tiers.get(draftTier.body.tier.id)).sold, 0);
    });

    it('requires a login', async () => {
      const response = await app.api('POST', '/api/bookings', { body: { tierId: tier.id, quantity: 1 } });
      assertError(response, 401, 'UNAUTHENTICATED');
    });

    it('gives every booking a unique reference', async () => {
      const big = (await app.createPublishedEvent({ tiers: [{ name: 'GA', priceCents: 0, capacity: 500 }] })).tiers[0];
      const references = new Set();
      for (let i = 0; i < 60; i += 1) {
        const response = await book('ada', 1, big.id);
        assert.equal(response.status, 201);
        references.add(response.body.booking.reference);
      }
      assert.equal(references.size, 60);
    });

    it('lets only the owner read a booking, and accepts the reference in any case', async () => {
      const { body: { booking } } = await book('ada', 1);
      const lower = await app.api('GET', `/api/bookings/${booking.reference.toLowerCase()}`, { user: 'ada' });
      assert.equal(lower.status, 200);
      assert.equal(lower.body.booking.id, booking.id);
      assertError(await app.api('GET', `/api/bookings/${booking.reference}`, { user: 'bayo' }), 403, 'FORBIDDEN');
      assertError(await app.api('GET', '/api/bookings/ZZZZZZZZ', { user: 'ada' }), 404, 'NOT_FOUND');
      assertError(await app.api('GET', '/api/bookings/bad%20ref!', { user: 'ada' }), 400, 'VALIDATION');
    });

    it('sells a single remaining seat to exactly one of many simultaneous requests', async () => {
      // Characterisation test, not a guarantee: it passes because the in-memory repository answers
      // immediately (see bookingService.js). Build 5 (SQLite) must make this true for real.
      const { tiers: [last] } = await app.createPublishedEvent({
        title: 'Last seat',
        tiers: [{ name: 'GA', priceCents: 100, capacity: 1 }],
      });
      const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => book(`user-${i}`, 1, last.id)));
      assert.equal(responses.filter((r) => r.status === 201).length, 1);
      assert.equal(responses.filter((r) => r.body.error?.code === 'SOLD_OUT').length, 19);
      assert.equal((await app.repository.tiers.get(last.id)).sold, 1);
    });
  });

  describe('S07: payment', () => {
    let tier;
    let booking;
    const pay = (reference, user, body) => app.api('POST', `/api/bookings/${reference}/pay`, { user, body });
    beforeEach(async () => {
      ({ tiers: [tier] } = await app.createPublishedEvent({ tiers: [{ name: 'General', priceCents: 2500, capacity: 3 }] }));
      ({ body: { booking } } = await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 2 } }));
    });

    it('marks a pending booking as paid and shows the reference code', async () => {
      const response = await pay(booking.reference, 'ada');
      assert.equal(response.status, 200);
      assert.equal(response.body.booking.status, 'paid');
      assert.equal(response.body.booking.reference, booking.reference);
      assert.match(response.body.booking.paymentId, /^pay_/);
      assert.equal((await app.repository.bookings.getByReference(booking.reference)).status, 'paid');
    });

    it('accepts an explicit successful mock payment method', async () => {
      assert.equal((await pay(booking.reference, 'ada', { paymentMethod: 'mock_success' })).body.booking.status, 'paid');
    });

    it('rejects a declined card with PAYMENT_DECLINED, keeps the booking pending, and allows a retry', async () => {
      const declined = await pay(booking.reference, 'ada', { paymentMethod: 'mock_declined' });
      assertError(declined, 402, 'PAYMENT_DECLINED');
      const stored = await app.repository.bookings.getByReference(booking.reference);
      assert.equal(stored.status, 'pending');
      assert.equal(stored.paymentId, undefined);
      assert.equal((await app.repository.tiers.get(tier.id)).sold, 2, 'the seats stay held');

      const retry = await pay(booking.reference, 'ada', { paymentMethod: 'mock_success' });
      assert.equal(retry.status, 200);
      assert.equal(retry.body.booking.status, 'paid');
    });

    it('only lets the person who made the booking pay for it', async () => {
      assertError(await pay(booking.reference, 'bayo'), 403, 'FORBIDDEN');
      assert.equal((await app.repository.bookings.getByReference(booking.reference)).status, 'pending');
      assertError(await pay(booking.reference, undefined), 401, 'UNAUTHENTICATED');
    });

    it('rejects paying for a cancelled booking with INVALID_TRANSITION', async () => {
      await app.api('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'ada' });
      assertError(await pay(booking.reference, 'ada'), 409, 'INVALID_TRANSITION');
      assert.equal((await app.repository.bookings.getByReference(booking.reference)).status, 'cancelled');
    });

    it('rejects a second payment for a paid booking', async () => {
      await pay(booking.reference, 'ada');
      assertError(await pay(booking.reference, 'ada'), 409, 'INVALID_TRANSITION');
    });

    it('answers NOT_FOUND for an unknown reference', async () => {
      assertError(await pay('ZZZZZZZZ', 'ada'), 404, 'NOT_FOUND');
    });

    it('rejects unknown payment methods and anything that looks like card data', async () => {
      assertError(await pay(booking.reference, 'ada', { paymentMethod: 'visa' }), 400, 'VALIDATION');
      assertError(await pay(booking.reference, 'ada', { cardNumber: '4242424242424242' }), 400, 'VALIDATION');
      assertError(await pay(booking.reference, 'ada', { paymentMethod: 'mock_success', cvv: '123' }), 400, 'VALIDATION');
      assert.equal((await app.repository.bookings.getByReference(booking.reference)).status, 'pending');
    });
  });

  describe('cancelling', () => {
    let tier;
    let booking;
    const cancel = (reference, user) => app.api('POST', `/api/bookings/${reference}/cancel`, { user });
    beforeEach(async () => {
      ({ tiers: [tier] } = await app.createPublishedEvent({ tiers: [{ name: 'General', priceCents: 2500, capacity: 3 }] }));
      ({ body: { booking } } = await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 2 } }));
    });

    it('cancels an unpaid booking and gives the seats back', async () => {
      const response = await cancel(booking.reference, 'ada');
      assert.equal(response.status, 200);
      assert.equal(response.body.booking.status, 'cancelled');
      assert.equal((await app.repository.tiers.get(tier.id)).sold, 0);
      assert.equal((await app.api('GET', '/api/events')).body.events[0].seatsLeft, 3);
    });

    it('releases the seats only once when cancelled twice', async () => {
      await cancel(booking.reference, 'ada');
      assertError(await cancel(booking.reference, 'ada'), 409, 'INVALID_TRANSITION');
      assert.equal((await app.repository.tiers.get(tier.id)).sold, 0);
    });

    it('cancels a paid booking with a refund by the policy (Build 8 replaced the Build 4 refusal)', async () => {
      await app.api('POST', `/api/bookings/${booking.reference}/pay`, { user: 'ada' });
      const response = await cancel(booking.reference, 'ada'); // the event is 15 days away on the test clock: 100%
      assert.equal(response.status, 200);
      assert.equal(response.body.booking.status, 'refunded');
      assert.equal(response.body.booking.refundCents, 5000); // 2 tickets x 2,500
      assert.equal((await app.repository.tiers.get(tier.id)).sold, 0);
    });

    it('only lets the owner cancel, and answers NOT_FOUND for an unknown reference', async () => {
      assertError(await cancel(booking.reference, 'bayo'), 403, 'FORBIDDEN');
      assertError(await cancel('ZZZZZZZZ', 'ada'), 404, 'NOT_FOUND');
      assert.equal((await app.repository.tiers.get(tier.id)).sold, 2);
    });

    it('lets freed seats be booked again', async () => {
      const book = (user, quantity) => app.api('POST', '/api/bookings', { user, body: { tierId: tier.id, quantity } });
      await book('bayo', 1);
      assertError(await book('chidi', 1), 409, 'SOLD_OUT');
      await cancel(booking.reference, 'ada');
      assert.equal((await book('chidi', 2)).status, 201);
    });
  });

  describe('invalid requests and consistent errors', () => {
    it('answers every failure with {"error":{"code","message"}} as JSON, never a stack trace', async () => {
      const { tiers: [tier] } = await app.createPublishedEvent();
      const json = { 'content-type': 'application/json' };
      const failures = [
        ['GET', '/api/nope', {}, 404, 'NOT_FOUND'],
        ['PUT', '/api/events', {}, 404, 'NOT_FOUND'],
        ['POST', '/api/events', { user: 'o', body: {} }, 400, 'VALIDATION'],
        ['POST', '/api/events', { body: {} }, 401, 'UNAUTHENTICATED'],
        ['POST', '/api/events/zzz/publish', { user: 'o' }, 404, 'NOT_FOUND'],
        ['GET', '/api/events?sortBy=x', {}, 400, 'VALIDATION'],
        ['POST', '/api/bookings', { user: 'a', body: { tierId: tier.id, quantity: 99 } }, 400, 'VALIDATION'],
        ['POST', '/api/bookings', { user: 'a', rawBody: '{', headers: json }, 400, 'INVALID_JSON'],
        ['POST', '/api/bookings/AAAAAAAA/pay', { user: 'a' }, 404, 'NOT_FOUND'],
        ['POST', '/api/bookings/AAAAAAAA/cancel', { user: 'a' }, 404, 'NOT_FOUND'],
      ];
      for (const [method, path, options, status, code] of failures) {
        const response = await app.api(method, path, options);
        assertError(response, status, code);
        assert.doesNotMatch(response.text, /\bat .*\.js|node_modules|stack/i, `${method} ${path} leaked internals`);
      }
    });

    it('rejects malformed JSON and bodies that are not a JSON object', async () => {
      const json = { 'content-type': 'application/json' };
      assertError(await app.api('POST', '/api/events', { user: 'o', rawBody: '{"title":', headers: json }), 400, 'INVALID_JSON');
      for (const rawBody of ['[]', '"text"', '42', 'null']) {
        assertError(await app.api('POST', '/api/events', { user: 'o', rawBody, headers: json }), 400, 'VALIDATION');
      }
      assertError(await app.api('POST', '/api/events', { user: 'o' }), 400, 'VALIDATION'); // no body at all
      const wrongType = { user: 'o', rawBody: '{"title":"T"}', headers: { 'content-type': 'text/plain' } };
      assertError(await app.api('POST', '/api/events', wrongType), 400, 'VALIDATION');
      assert.deepEqual(await app.repository.events.list(), []);
    });

    it('rejects a body over the size limit with 413', async () => {
      const huge = JSON.stringify({ title: 'x'.repeat(1_100_000), city: 'C', startsAt: '2026-12-05' });
      const response = await app.api('POST', '/api/events', {
        user: 'o',
        rawBody: huge,
        headers: { 'content-type': 'application/json' },
      });
      assertError(response, 413, 'PAYLOAD_TOO_LARGE');
    });

    it('keeps non-ASCII text intact, even in a large body split over many chunks', async () => {
      const title = 'Ọdún Àjínde — 音楽祭 🎶'.repeat(20_000); // far more than one network chunk
      const response = await app.api('POST', '/api/events', {
        user: 'o',
        body: { title, city: 'Ibadan', startsAt: '2026-12-05' },
      });
      assert.equal(response.status, 201);
      assert.equal(response.body.event.title, title.trim());
    });

    it('still answers /health and unknown /api routes the Build 3 way', async () => {
      assert.deepEqual((await app.api('GET', '/health')).body, { status: 'ok' });
      assertError(await app.api('GET', '/api'), 404, 'NOT_FOUND');
    });
  });
});

describe(`REST API with a payment-gateway spy (${name} repository)`, () => {
  async function withSpy(run) {
    const charges = [];
    const spy = {
      charge: async (request) => {
        charges.push(request);
        return mockPaymentGateway.charge(request);
      },
    };
    const app = await startTestApp({ paymentGateway: spy, makeBackend });
    try {
      await run(app, charges);
    } finally {
      await app.close();
    }
  }

  it('charges a booking exactly once, however many times payment is attempted', () =>
    withSpy(async (app, charges) => {
      const { tiers: [tier] } = await app.createPublishedEvent({ tiers: [{ name: 'General', priceCents: 2500, capacity: 3 }] });
      const { body: { booking } } = await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 2 } });
      const path = `/api/bookings/${booking.reference}/pay`;

      assert.equal((await app.api('POST', path, { user: 'ada' })).status, 200);
      assertError(await app.api('POST', path, { user: 'ada' }), 409, 'INVALID_TRANSITION');
      assertError(await app.api('POST', path, { user: 'bayo' }), 403, 'FORBIDDEN');

      assert.equal(charges.length, 1);
      assert.deepEqual(charges[0], { amountCents: 5000, reference: booking.reference, paymentMethod: undefined });
    }));

  it("never charges a cancelled booking or someone else's booking", () =>
    withSpy(async (app, charges) => {
      const { tiers: [tier] } = await app.createPublishedEvent();
      const { body: { booking } } = await app.api('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 1 } });
      await app.api('POST', `/api/bookings/${booking.reference}/pay`, { user: 'bayo' });
      await app.api('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'ada' });
      await app.api('POST', `/api/bookings/${booking.reference}/pay`, { user: 'ada' });
      assert.equal(charges.length, 0);
    }));
});
}
