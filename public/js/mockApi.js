// A pretend server that lives in the browser. It answers with the SAME shapes and error codes as the real
// API (see docs/api-examples.md), so switching to the real one in Build 7 changes only api.js.
// It never touches the DOM, so Node can test it.

import { ApiError } from './apiError.js';
import { MOCK_EVENTS } from './mockData.js';

export const HOLD_MINUTES = 10; // how long seats stay held while someone checks out

export { ApiError };

const REFERENCE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

export function createMockApi({ latencyMs = 150, now = () => Date.now(), events = MOCK_EVENTS } = {}) {
  const tiers = new Map();
  const state = events.map((event) => ({ ...event, tiers: event.tiers.map((tier) => ({ ...tier })) }));
  for (const event of state) for (const tier of event.tiers) tiers.set(tier.id, { tier, event });
  const bookings = new Map(); // reference -> booking

  const pause = () => new Promise((resolve) => setTimeout(resolve, latencyMs));
  const seatsLeft = (tier) => tier.capacity - tier.sold;

  // Pending bookings whose hold ran out give their seats back (the real server does this in Build 8).
  function releaseExpiredHolds() {
    for (const booking of bookings.values()) {
      if (booking.status === 'pending' && Date.parse(booking.expiresAt) <= now()) {
        booking.status = 'cancelled';
        tiers.get(booking.tierId).tier.sold -= booking.quantity;
      }
    }
  }

  function summary(event) {
    const prices = event.tiers.map((tier) => tier.priceCents);
    return {
      id: event.id, title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt, status: 'published',
      tierCount: event.tiers.length,
      minPriceCents: prices.length ? Math.min(...prices) : null,
      seatsLeft: event.tiers.reduce((sum, tier) => sum + seatsLeft(tier), 0),
      tiers: event.tiers.map((tier) => ({
        id: tier.id, name: tier.name, priceCents: tier.priceCents, capacity: tier.capacity, seatsLeft: seatsLeft(tier),
      })),
    };
  }

  const bookingView = (booking) => {
    const { event, tier } = tiers.get(booking.tierId);
    return {
      ...booking,
      tierName: tier.name,
      event: { id: event.id, title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt },
    };
  };

  function parseDate(value, name) {
    const time = Date.parse(value);
    if (Number.isNaN(time)) throw new ApiError('VALIDATION', `${name} must be a valid date`);
    return time;
  }

  const SORTS = {
    date: (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt),
    price: (a, b) => (a.minPriceCents ?? Infinity) - (b.minPriceCents ?? Infinity),
    availability: (a, b) => b.seatsLeft - a.seatsLeft,
  };

  return {
    async listEvents(params = {}) {
      await pause();
      releaseExpiredHolds();
      const { q, city, from, to, maxPriceCents, onlyAvailable, sortBy = 'date' } = params;
      if (!SORTS[sortBy]) throw new ApiError('VALIDATION', 'sortBy must be date, price or availability');
      if (maxPriceCents !== undefined && maxPriceCents !== null && (!Number.isInteger(maxPriceCents) || maxPriceCents < 0)) {
        throw new ApiError('VALIDATION', 'maxPriceCents must be a whole number of cents');
      }

      let found = state.map(summary);
      if (q) found = found.filter((e) => `${e.title} ${e.venue}`.toLowerCase().includes(q.trim().toLowerCase()));
      if (city) found = found.filter((e) => e.city.toLowerCase() === city.trim().toLowerCase());
      if (from) {
        const start = parseDate(from, 'from');
        found = found.filter((e) => Date.parse(e.startsAt) >= start);
      }
      if (to) {
        const end = parseDate(to, 'to') + (/^\d{4}-\d{2}-\d{2}$/.test(to) ? 86_400_000 - 1 : 0); // a plain date means the whole day
        found = found.filter((e) => Date.parse(e.startsAt) <= end);
      }
      if (maxPriceCents !== undefined && maxPriceCents !== null) found = found.filter((e) => e.minPriceCents !== null && e.minPriceCents <= maxPriceCents);
      if (onlyAvailable) found = found.filter((e) => e.seatsLeft > 0);

      // Stable: equal items keep title, then id, order.
      found.sort((a, b) => SORTS[sortBy](a, b) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
      return { events: found };
    },

    async getEvent(id) {
      await pause();
      releaseExpiredHolds();
      const event = state.find((candidate) => candidate.id === id);
      if (!event) throw new ApiError('NOT_FOUND', 'Event not found', 404);
      return { event: summary(event) };
    },

    async createBooking({ tierId, quantity }) {
      await pause();
      releaseExpiredHolds();
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
        throw new ApiError('VALIDATION', 'Quantity must be a whole number from 1 to 10');
      }
      const entry = tiers.get(tierId);
      if (!entry) throw new ApiError('NOT_FOUND', 'Ticket tier not found', 404);
      const left = seatsLeft(entry.tier);
      if (quantity > left) {
        throw new ApiError('SOLD_OUT', left === 0 ? `${entry.tier.name} is sold out` : `Only ${left} ticket(s) left in ${entry.tier.name}`, 409);
      }
      entry.tier.sold += quantity;
      const bytes = crypto.getRandomValues(new Uint8Array(8));
      const reference = Array.from(bytes, (byte) => REFERENCE_ALPHABET[byte % REFERENCE_ALPHABET.length]).join('');
      const created = now();
      const booking = {
        id: crypto.randomUUID(), reference, userId: 'mock-user', tierId, quantity,
        amountCents: entry.tier.priceCents * quantity, status: 'pending',
        createdAt: new Date(created).toISOString(), expiresAt: new Date(created + HOLD_MINUTES * 60_000).toISOString(),
      };
      bookings.set(reference, booking);
      return { booking: bookingView(booking) };
    },

    async pay(reference, { paymentMethod = 'mock_success' } = {}) {
      await pause();
      const booking = bookings.get(String(reference).toUpperCase());
      if (!booking) throw new ApiError('NOT_FOUND', 'Booking not found', 404);
      if (booking.status === 'pending' && Date.parse(booking.expiresAt) <= now()) {
        releaseExpiredHolds();
        throw new ApiError('BOOKING_EXPIRED', 'The seat hold ran out. Please book again.', 410);
      }
      if (booking.status !== 'pending') throw new ApiError('INVALID_TRANSITION', `A ${booking.status} booking cannot be paid`, 409);
      if (!['mock_success', 'mock_declined'].includes(paymentMethod)) throw new ApiError('VALIDATION', 'Unknown payment method');
      if (paymentMethod === 'mock_declined') {
        throw new ApiError('PAYMENT_DECLINED', 'The payment was declined. The booking is still pending; you can try again.', 402);
      }
      booking.status = 'paid';
      booking.paymentId = `pay_${crypto.randomUUID()}`;
      booking.paidAt = new Date(now()).toISOString();
      return { booking: bookingView(booking) };
    },
  };
}
