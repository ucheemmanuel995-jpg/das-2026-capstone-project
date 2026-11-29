// Refund policy, as a pure function: same inputs, same answer, no clock, no database.
//   7 days or more before the start -> 100%
//   2 days or more                  ->  50%
//   less than 2 days                ->   0%   (the seats are still released)
// An exact boundary belongs to the BETTER tier: exactly 7 days is 100%, exactly 2 days is 50%.
// Once the event has started (now >= startsAt) there is nothing to cancel: EVENT_STARTED.

import { DomainError } from './errors.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export const REFUND_TIERS = Object.freeze([
  Object.freeze({ minDaysBefore: 7, percent: 100 }),
  Object.freeze({ minDaysBefore: 2, percent: 50 }),
  Object.freeze({ minDaysBefore: 0, percent: 0 }),
]);

function toTime(value, name) {
  const time = value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(time)) throw new DomainError('VALIDATION', `${name} must be a valid date`);
  return time;
}

export function calculateRefund({ amountCents, startsAt, now } = {}) {
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    throw new DomainError('VALIDATION', 'amountCents must be a whole number of cents');
  }
  const untilStart = toTime(startsAt, 'startsAt') - toTime(now, 'now');
  if (untilStart <= 0) throw new DomainError('EVENT_STARTED', 'The event has already started, so this booking can no longer be cancelled');

  const { percent } = REFUND_TIERS.find((tier) => untilStart >= tier.minDaysBefore * DAY_MS);
  // Integer maths: amount * percent / 100, rounded DOWN to a whole cent (never refund more than was paid).
  return { refundCents: Math.floor((amountCents * percent) / 100), percent };
}
