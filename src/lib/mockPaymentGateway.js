// A pretend payment provider. No money moves and no card number is ever seen.
// The caller chooses the outcome with a "payment method" token instead of a card:
//   mock_success  - approved (the default)
//   mock_declined - declined
//
// It resolves immediately, with no timers, so the result is predictable.
// charge() RETURNS a result; it does not throw for a decline. Deciding what a
// decline means for a booking is the booking service's job.

import { DomainError } from '../domain/errors.js';
import { newId } from '../domain/ids.js';

export const PAYMENT_METHODS = Object.freeze({
  SUCCESS: 'mock_success',
  DECLINED: 'mock_declined',
});

const ALLOWED_FIELDS = new Set(['amountCents', 'reference', 'paymentMethod']);

export async function charge(request = {}) {
  // Anything else (cardNumber, cvv, ...) is refused outright so it can never be stored or logged.
  for (const field of Object.keys(request)) {
    if (!ALLOWED_FIELDS.has(field)) {
      throw new DomainError('VALIDATION', `The payment gateway does not accept "${field}"`);
    }
  }
  const { amountCents, reference, paymentMethod = PAYMENT_METHODS.SUCCESS } = request;

  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'amountCents must be a whole number of cents');
  }
  if (!Object.values(PAYMENT_METHODS).includes(paymentMethod)) {
    throw new DomainError('VALIDATION', `paymentMethod must be one of: ${Object.values(PAYMENT_METHODS).join(', ')}`);
  }

  if (paymentMethod === PAYMENT_METHODS.DECLINED) {
    return { approved: false, paymentId: null, reference, amountCents, reason: 'card_declined' };
  }
  return { approved: true, paymentId: `pay_${newId()}`, reference, amountCents, reason: null };
}

// Gives money back for an earlier charge. Like charge() it returns a result and never sees a card.
// It always approves; the booking service decides WHEN a refund is owed and for how much.
export async function refund(request = {}) {
  for (const field of Object.keys(request)) {
    if (!['paymentId', 'amountCents', 'reference'].includes(field)) {
      throw new DomainError('VALIDATION', `The payment gateway does not accept "${field}"`);
    }
  }
  const { paymentId, amountCents, reference } = request;
  if (typeof paymentId !== 'string' || !paymentId.startsWith('pay_')) {
    throw new DomainError('VALIDATION', 'paymentId must be the id of an earlier payment');
  }
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'amountCents must be a whole number of cents');
  }
  return { approved: true, refundId: `ref_${newId()}`, paymentId, reference, amountCents };
}
