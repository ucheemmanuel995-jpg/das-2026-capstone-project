import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { backends } from './helpers/repositoryFactories.js';

const event = (extra = {}) => ({
  id: 'e1', organizerId: 'org', title: 'T', city: 'Lagos', venue: '', startsAt: '2026-12-05T17:00:00.000Z',
  status: 'draft', tierIds: [], ...extra,
});
const tier = (extra = {}) => ({ id: 't1', eventId: 'e1', name: 'General', priceCents: 100, capacity: 3, sold: 0, ...extra });
const booking = (extra = {}) => ({
  id: 'b1', reference: 'ABCD2345', userId: 'ada', tierId: 't1', quantity: 2, amountCents: 200,
  status: 'pending', createdAt: '2026-10-30T10:00:00.000Z', ...extra,
});

for (const [name, makeBackend] of backends) {
  describe(`${name} repository`, () => {
    let backend;
    let repository;
    beforeEach(async () => {
      backend = await makeBackend();
      repository = backend.repository;
      await repository.events.create(event());
      await repository.tiers.create(tier());
    });
    afterEach(() => backend.close());

    it('stores and fetches events, tiers and bookings asynchronously', async () => {
      const pending = repository.bookings.create(booking());
      assert.ok(pending instanceof Promise);
      await pending;

      assert.equal((await repository.events.get('e1')).title, 'T');
      assert.deepEqual((await repository.events.get('e1')).tierIds, ['t1'], 'the event lists its tiers');
      assert.deepEqual((await repository.tiers.listByEvent('e1')).map((t) => t.id), ['t1']);
      assert.deepEqual(await repository.tiers.listByEvent('other'), []);
      assert.deepEqual(await repository.bookings.getByReference('ABCD2345'), booking());
      assert.equal(await repository.bookings.getByReference('NOPE'), undefined);
      assert.equal(await repository.events.get('missing'), undefined);
      assert.equal((await repository.events.list()).length, 1);
    });

    it('hands out copies, so changing a fetched object saves nothing until update()', async () => {
      const fetched = await repository.events.get('e1');
      fetched.title = 'Changed';
      assert.equal((await repository.events.get('e1')).title, 'T');
      await repository.events.update(fetched);
      assert.equal((await repository.events.get('e1')).title, 'Changed');
    });

    it('refuses duplicate ids and duplicate booking references', async () => {
      await repository.bookings.create(booking());
      await assert.rejects(repository.bookings.create(booking({ reference: 'BBBB3333' })), { code: 'DUPLICATE_ID' });
      await assert.rejects(repository.bookings.create(booking({ id: 'b2' })), { code: 'DUPLICATE_REFERENCE' });
      assert.equal((await repository.bookings.list()).length, 1);
    });

    it('cannot update a row that does not exist or change a booking reference', async () => {
      await assert.rejects(repository.events.update(event({ id: 'nope' })), { code: 'NOT_FOUND' });
      await repository.bookings.create(booking());
      await assert.rejects(repository.bookings.update(booking({ reference: 'CCCC4444' })));
      assert.equal((await repository.bookings.get('b1')).reference, 'ABCD2345');
    });

    it('never lets tiers.update() change the seats sold', async () => {
      await repository.bookings.createReservingSeats(booking());
      await repository.tiers.update(tier({ name: 'Renamed', sold: 0 }));
      const stored = await repository.tiers.get('t1');
      assert.equal(stored.name, 'Renamed');
      assert.equal(stored.sold, 2);
    });

    describe('createReservingSeats', () => {
      it('takes the seats and saves the booking together', async () => {
        const saved = await repository.bookings.createReservingSeats(booking());
        assert.deepEqual(saved, booking());
        assert.equal((await repository.tiers.get('t1')).sold, 2);
        assert.equal((await repository.bookings.list()).length, 1);
      });

      it('answers null and changes nothing when there are not enough seats', async () => {
        await repository.bookings.createReservingSeats(booking());
        const refused = await repository.bookings.createReservingSeats(booking({ id: 'b2', reference: 'EEEE5555' }));
        assert.equal(refused, null);
        assert.equal((await repository.tiers.get('t1')).sold, 2);
        assert.equal((await repository.bookings.list()).length, 1);
      });

      it('allows exactly the last seat and never more', async () => {
        await repository.bookings.createReservingSeats(booking({ quantity: 2 }));
        assert.ok(await repository.bookings.createReservingSeats(booking({ id: 'b2', reference: 'EEEE5555', quantity: 1 })));
        assert.equal(await repository.bookings.createReservingSeats(booking({ id: 'b3', reference: 'FFFF6666', quantity: 1 })), null);
        assert.equal((await repository.tiers.get('t1')).sold, 3);
      });

      it('gives the seats back when the reference is already used', async () => {
        await repository.bookings.createReservingSeats(booking({ quantity: 1 }));
        await assert.rejects(
          repository.bookings.createReservingSeats(booking({ id: 'b2', quantity: 1 })),
          { code: 'DUPLICATE_REFERENCE' },
        );
        assert.equal((await repository.tiers.get('t1')).sold, 1, 'the failed booking holds no seats');
        assert.equal((await repository.bookings.list()).length, 1);
      });
    });

    describe('cancelReleasingSeats', () => {
      it('cancels a pending booking and frees its seats', async () => {
        await repository.bookings.createReservingSeats(booking());
        const cancelled = await repository.bookings.cancelReleasingSeats('b1');
        assert.equal(cancelled.status, 'cancelled');
        assert.equal((await repository.tiers.get('t1')).sold, 0);
      });

      it('frees the seats only once', async () => {
        await repository.bookings.createReservingSeats(booking());
        await repository.bookings.createReservingSeats(booking({ id: 'b2', reference: 'EEEE5555', quantity: 1 }));
        assert.ok(await repository.bookings.cancelReleasingSeats('b1'));
        assert.equal(await repository.bookings.cancelReleasingSeats('b1'), null);
        assert.equal((await repository.tiers.get('t1')).sold, 1, "only b2's seat is still held");
      });

      it('leaves a paid booking alone, and answers null for an unknown id', async () => {
        await repository.bookings.createReservingSeats(booking());
        await repository.bookings.transitionStatus('b1', 'pending', 'paid', { paymentId: 'pay_1', paidAt: 'now' });
        assert.equal(await repository.bookings.cancelReleasingSeats('b1'), null);
        assert.equal(await repository.bookings.cancelReleasingSeats('nope'), null);
        assert.equal((await repository.tiers.get('t1')).sold, 2);
      });
    });

    describe('transitionStatus', () => {
      it('changes the status only if the booking is still in the expected one', async () => {
        await repository.bookings.createReservingSeats(booking());
        const paid = await repository.bookings.transitionStatus('b1', 'pending', 'paid', { paymentId: 'pay_1', paidAt: '2026-10-30T11:00:00.000Z' });
        assert.equal(paid.status, 'paid');
        assert.equal(paid.paymentId, 'pay_1');
        assert.equal(paid.paidAt, '2026-10-30T11:00:00.000Z');
        assert.equal(await repository.bookings.transitionStatus('b1', 'pending', 'paid', { paymentId: 'pay_2' }), null);
        assert.equal((await repository.bookings.get('b1')).paymentId, 'pay_1', 'the second attempt changed nothing');
      });
    });
  });
}
