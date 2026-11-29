import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PAYMENT_METHODS, charge } from '../src/lib/mockPaymentGateway.js';

describe('mock payment gateway', () => {
  it('is asynchronous and approves by default', async () => {
    const promise = charge({ amountCents: 5000, reference: 'ABCD2345' });
    assert.ok(promise instanceof Promise);
    const result = await promise;
    assert.equal(result.approved, true);
    assert.match(result.paymentId, /^pay_/);
    assert.equal(result.amountCents, 5000);
  });

  it('declines when asked, without a payment id, and without throwing', async () => {
    const result = await charge({ amountCents: 5000, reference: 'ABCD2345', paymentMethod: PAYMENT_METHODS.DECLINED });
    assert.deepEqual(result, { approved: false, paymentId: null, reference: 'ABCD2345', amountCents: 5000, reason: 'card_declined' });
  });

  it('gives each approved charge its own payment id', async () => {
    const a = await charge({ amountCents: 1, reference: 'A' });
    const b = await charge({ amountCents: 1, reference: 'A' });
    assert.notEqual(a.paymentId, b.paymentId);
  });

  it('accepts a zero amount but not fractions, negatives or text', async () => {
    assert.equal((await charge({ amountCents: 0, reference: 'A' })).approved, true);
    for (const amountCents of [1.5, -1, '100', undefined, null]) {
      await assert.rejects(charge({ amountCents, reference: 'A' }), { code: 'VALIDATION' });
    }
  });

  it('refuses card numbers and any other field it does not know', async () => {
    await assert.rejects(charge({ amountCents: 100, cardNumber: '4242424242424242' }), { code: 'VALIDATION' });
    await assert.rejects(charge({ amountCents: 100, cvv: '123' }), { code: 'VALIDATION' });
    await assert.rejects(charge({ amountCents: 100, paymentMethod: 'visa' }), { code: 'VALIDATION' });
  });
});
