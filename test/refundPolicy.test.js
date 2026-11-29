// S09 refund policy: every boundary, as a pure function (no database, no clock).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calculateRefund } from '../src/domain/refundPolicy.js';
import { DAY, HOUR, MINUTE } from '../src/lib/clock.js';

const startsAt = new Date('2026-12-20T10:00:00.000Z');
const at = (millisecondsBefore) => ({ startsAt, now: new Date(startsAt.getTime() - millisecondsBefore) });

describe('calculateRefund', () => {
  const cases = [
    ['30 days before', 30 * DAY, 100],
    ['exactly 7 days before (the boundary belongs to the better tier)', 7 * DAY, 100],
    ['7 days minus 1 millisecond', 7 * DAY - 1, 50],
    ['6 days 23 hours before', 6 * DAY + 23 * HOUR, 50],
    ['3 days before', 3 * DAY, 50],
    ['exactly 2 days before (the boundary belongs to the better tier)', 2 * DAY, 50],
    ['2 days minus 1 millisecond', 2 * DAY - 1, 0],
    ['1 day 23 hours before', 1 * DAY + 23 * HOUR, 0],
    ['1 day before', DAY, 0],
    ['1 minute before the start', MINUTE, 0],
    ['1 millisecond before the start', 1, 0],
  ];
  for (const [label, before, percent] of cases) {
    it(`${label}: ${percent}%`, () => {
      const result = calculateRefund({ amountCents: 10_000, ...at(before) });
      assert.equal(result.percent, percent);
      assert.equal(result.refundCents, percent * 100);
    });
  }

  it('throws EVENT_STARTED at the start time and after it', () => {
    assert.throws(() => calculateRefund({ amountCents: 100, ...at(0) }), { code: 'EVENT_STARTED' });
    assert.throws(() => calculateRefund({ amountCents: 100, ...at(-DAY) }), { code: 'EVENT_STARTED' });
  });

  it('rounds DOWN to a whole cent, so the refund is never more than the policy says', () => {
    assert.equal(calculateRefund({ amountCents: 1001, ...at(3 * DAY) }).refundCents, 500); // 500.5 -> 500
    assert.equal(calculateRefund({ amountCents: 1, ...at(3 * DAY) }).refundCents, 0);
    assert.equal(calculateRefund({ amountCents: 1001, ...at(10 * DAY) }).refundCents, 1001);
    assert.equal(calculateRefund({ amountCents: 0, ...at(10 * DAY) }).refundCents, 0);
  });

  it('always returns whole cents, even for awkward amounts', () => {
    for (let amount = 0; amount < 300; amount += 1) {
      for (const before of [10 * DAY, 3 * DAY, DAY]) {
        const { refundCents } = calculateRefund({ amountCents: amount, ...at(before) });
        assert.ok(Number.isInteger(refundCents) && refundCents >= 0 && refundCents <= amount);
      }
    }
  });

  it('accepts ISO text as well as Date objects and rejects bad input with VALIDATION', () => {
    assert.equal(calculateRefund({ amountCents: 100, startsAt: '2026-12-20T10:00:00Z', now: '2026-12-01T00:00:00Z' }).percent, 100);
    for (const bad of [{ amountCents: 1.5 }, { amountCents: -1 }, { amountCents: '100' }, { startsAt: 'nope' }, { now: undefined }]) {
      assert.throws(() => calculateRefund({ amountCents: 100, startsAt, now: new Date(0), ...bad }), { code: 'VALIDATION' });
    }
  });
});
