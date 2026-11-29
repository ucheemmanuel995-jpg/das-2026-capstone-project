import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryRepository } from '../src/repositories/memory.js';

describe('in-memory repository', () => {
  let repository;
  beforeEach(() => {
    repository = createMemoryRepository();
  });

  it('stores and fetches events, tiers and bookings asynchronously', async () => {
    const pending = repository.events.create({ id: 'e1', title: 'T', tierIds: [] });
    assert.ok(pending instanceof Promise);
    await pending;
    await repository.tiers.create({ id: 't1', eventId: 'e1', sold: 0 });
    await repository.bookings.create({ id: 'b1', reference: 'ABCD2345', status: 'pending' });

    assert.equal((await repository.events.get('e1')).title, 'T');
    assert.deepEqual((await repository.tiers.listByEvent('e1')).map((t) => t.id), ['t1']);
    assert.deepEqual(await repository.tiers.listByEvent('other'), []);
    assert.equal((await repository.bookings.getByReference('ABCD2345')).id, 'b1');
    assert.equal(await repository.bookings.getByReference('NOPE'), undefined);
    assert.equal(await repository.events.get('missing'), undefined);
  });

  it('hands out copies, but tier updates cannot change seats sold', async () => {
  await repository.tiers.create({
    id: 't1',
    eventId: 'e1',
    sold: 0,
  });

  const fetched = await repository.tiers.get('t1');

  fetched.sold = 5;

  // Changing the fetched copy must not change stored data.
  assert.equal((await repository.tiers.get('t1')).sold, 0);

  // Even an explicit update must preserve the original sold count.
  await repository.tiers.update(fetched);

  assert.equal((await repository.tiers.get('t1')).sold, 0);
  });

  it('stores a copy of what it is given', async () => {
    const tier = { id: 't1', eventId: 'e1', sold: 0 };
    await repository.tiers.create(tier);
    tier.sold = 7;
    assert.equal((await repository.tiers.get('t1')).sold, 0);
  });

  it('refuses duplicate ids and duplicate booking references', async () => {
    await repository.bookings.create({ id: 'b1', reference: 'AAAA2222' });
    await assert.rejects(repository.bookings.create({ id: 'b1', reference: 'BBBB3333' }), { code: 'DUPLICATE_ID' });
    await assert.rejects(repository.bookings.create({ id: 'b2', reference: 'AAAA2222' }), { code: 'DUPLICATE_REFERENCE' });
    assert.equal((await repository.bookings.list()).length, 1);
  });

  it('cannot update a row that does not exist or change a booking reference', async () => {
    await assert.rejects(repository.events.update({ id: 'nope' }), { code: 'NOT_FOUND' });
    await repository.bookings.create({ id: 'b1', reference: 'AAAA2222', status: 'pending' });
    await assert.rejects(repository.bookings.update({ id: 'b1', reference: 'CCCC4444' }));
    assert.equal((await repository.bookings.get('b1')).reference, 'AAAA2222');
  });
});
