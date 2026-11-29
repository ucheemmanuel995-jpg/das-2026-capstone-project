import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addTier, createEvent, createStore } from '../src/domain/inventory.js';
import { statusForCode } from '../src/http/app.js';

const base = { title: 'T', city: 'Lagos', startsAt: '2026-12-05T17:00:00Z' };

describe('createEvent input checks', () => {
  it('rejects a startsAt that is not a date string (null, 0, objects) and saves nothing', () => {
    const store = createStore();
    for (const startsAt of [null, 0, 1700000000000, {}, [], true, undefined, '', 'nope']) {
      assert.throws(() => createEvent(store, { ...base, startsAt }), { code: 'VALIDATION' });
    }
    assert.equal(store.events.size, 0);
  });

  it('rejects a venue that is not text, and defaults a missing venue to empty', () => {
    const store = createStore();
    assert.throws(() => createEvent(store, { ...base, venue: { a: 1 } }), { code: 'VALIDATION' });
    assert.throws(() => createEvent(store, { ...base, venue: null }), { code: 'VALIDATION' });
    assert.equal(createEvent(store, base).venue, '');
    assert.equal(createEvent(store, { ...base, venue: '  Yaba Hub ' }).venue, 'Yaba Hub');
  });

  it('a failed addTier leaves the event without a tier', () => {
    const store = createStore();
    const event = createEvent(store, base);
    assert.throws(() => addTier(store, event.id, { name: 'x', priceCents: 1.5, capacity: 3 }), { code: 'VALIDATION' });
    assert.deepEqual(event.tierIds, []);
    assert.equal(store.tiers.size, 0);
  });
});

describe('error code to HTTP status', () => {
  it('maps every documented code and falls back to 400', () => {
    const expected = {
      VALIDATION: 400, INVALID_JSON: 400, UNAUTHENTICATED: 401, PAYMENT_DECLINED: 402, FORBIDDEN: 403,
      NOT_FOUND: 404, SOLD_OUT: 409, INVALID_STATE: 409, INVALID_TRANSITION: 409, PAYLOAD_TOO_LARGE: 413,
    };
    for (const [code, status] of Object.entries(expected)) assert.equal(statusForCode(code), status, code);
    assert.equal(statusForCode('SOMETHING_NEW'), 400);
  });
});
