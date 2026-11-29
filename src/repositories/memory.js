// In-memory repository: the only place that knows where data lives.
// src/repositories/sqlite.js has exactly the same methods, so services work with either.
//
// Rules of this layer: store and fetch. No business decisions (who may pay, how many
// tickets are allowed...) belong here.
//
// Every method is async (a real database is) and hands out COPIES. A service
// that changes an object it read changes nothing until it saves it, as with a database row.
//
// Seats are special. `sold` is never written by update(). It only changes inside the
// compound operations below, which check and change it in ONE step with no `await`
// in between, the in-memory version of the single atomic SQL statement the SQLite
// repository uses.

import { DomainError } from '../domain/errors.js';

const copy = (value) => (value === undefined ? undefined : structuredClone(value));

function createCollection(name, { unique = [] } = {}) {
  const rows = new Map(); // id -> row
  const indexes = Object.fromEntries(unique.map((field) => [field, new Map()])); // field -> value -> id

  // Synchronous on purpose: the compound operations need to insert and change other rows in one go.
  function insert(row) {
    if (rows.has(row.id)) throw new DomainError('DUPLICATE_ID', `${name} id already exists`);
    for (const field of unique) {
      if (row[field] != null && indexes[field].has(row[field])) {
        throw new DomainError(`DUPLICATE_${field.toUpperCase()}`, `${name} ${field} already exists`);
      }
    }
    const stored = copy(row);
    rows.set(stored.id, stored);
    for (const field of unique) if (stored[field] != null) indexes[field].set(stored[field], stored.id);
    return stored;
  }

  return {
    rows,
    insert,
    create: async (row) => copy(insert(row)),
    get: async (id) => copy(rows.get(id)),
    async getBy(field, value) {
      const id = indexes[field]?.get(value);
      return id === undefined ? undefined : copy(rows.get(id));
    },
    // Replaces a whole row. Unique fields may not change.
    async update(row, { keep = [] } = {}) {
      const current = rows.get(row.id);
      if (!current) throw new DomainError('NOT_FOUND', `${name} not found`);
      for (const field of unique) {
        if (current[field] !== row[field]) throw new Error(`${name} ${field} cannot be changed`);
      }
      const stored = copy(row);
      for (const field of keep) stored[field] = current[field];
      rows.set(stored.id, stored);
      return copy(stored);
    },
    list: async (filter = () => true) => [...rows.values()].filter(filter).map(copy),
  };
}

export function createMemoryRepository() {
  const events = createCollection('Event');
  const tiers = createCollection('Ticket tier');
  const bookings = createCollection('Booking', { unique: ['reference'] });
  const users = createCollection('User', { unique: ['email'] });
  const waitlist = createCollection('Waitlist entry');
  const activeInLine = (entry) => entry.status === 'waiting' || entry.status === 'offered';

  const withTierIds = (event) =>
    event && { ...event, tierIds: [...tiers.rows.values()].filter((tier) => tier.eventId === event.id).map((tier) => tier.id) };

  return {
    users: {
      create: users.create,
      get: users.get,
      getByEmail: (email) => users.getBy('email', email), // emails are stored in lower case by the auth service
    },
    events: {
      // An event's tierIds always come from the tiers themselves (as in SQLite, where they are a query),
      // so they can never disagree with the tiers that really exist.
      create: async (event) => withTierIds(await events.create(event)),
      get: async (id) => withTierIds(await events.get(id)),
      update: async (event) => withTierIds(await events.update(event)),
      list: async (filter) => (await events.list(filter)).map(withTierIds),
    },
    tiers: {
      create: tiers.create,
      get: tiers.get,
      update: (tier) => tiers.update(tier, { keep: ['sold'] }), // seats change only via the bookings operations
      list: tiers.list,
      listByEvent: (eventId) => tiers.list((tier) => tier.eventId === eventId),
    },
    bookings: {
      create: bookings.create,
      get: bookings.get,
      getByReference: (reference) => bookings.getBy('reference', reference), // O(1): hash index
      update: bookings.update,
      list: bookings.list,

      // Saves the booking AND takes its seats, as one step. Returns the booking, or null when the
      // tier does not have that many seats left (nothing is changed). Throws DUPLICATE_REFERENCE
      // (nothing is changed) if the reference is already used.
      async createReservingSeats(booking) {
        const tier = tiers.rows.get(booking.tierId);
        if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        if (tier.sold + booking.quantity > tier.capacity) return null;
        const stored = bookings.insert(booking); // may throw before anything else changes
        tier.sold += booking.quantity;
        return copy(stored);
      },

      // Moves a booking from `from` (default: pending) to `to` (default: cancelled) AND gives its seats
      // back, as one step. Returns the booking, or null if it was no longer in `from` (so seats can
      // never be released twice, however many requests race for it).
      async cancelReleasingSeats(id, { from = 'pending', to = 'cancelled', reason, refundCents } = {}) {
        const booking = bookings.rows.get(id);
        if (!booking || booking.status !== from) return null;
        booking.status = to;
        if (reason !== undefined) booking.cancelReason = reason;
        if (refundCents !== undefined) booking.refundCents = refundCents;
        tiers.rows.get(booking.tierId).sold -= booking.quantity;
        return copy(booking);
      },

      // Admits a booking: only one that is still 'paid' becomes 'checked_in'. Null otherwise (already used,
      // refunded...). Check and change happen together, with no await between them.
      async checkIn(id, { checkedInAt, checkedInBy }) {
        const booking = bookings.rows.get(id);
        if (!booking || booking.status !== 'paid') return null;
        Object.assign(booking, { status: 'checked_in', checkedInAt, checkedInBy });
        return copy(booking);
      },

      // Pending bookings whose seat hold has ended (expiresAt <= now, ISO text compares in time order).
      listExpired: async (nowIso) => [...bookings.rows.values()].filter((b) => b.status === 'pending' && b.expiresAt !== undefined && b.expiresAt <= nowIso).map(copy),

      // Moves a booking from one status to another ONLY if it is still in `from`.
      // Returns the updated booking, or null if somebody else changed it first.
      async transitionStatus(id, from, to, { paymentId, paidAt } = {}) {
        const booking = bookings.rows.get(id);
        if (!booking || booking.status !== from) return null;
        booking.status = to;
        if (paymentId !== undefined) booking.paymentId = paymentId;
        if (paidAt !== undefined) booking.paidAt = paidAt;
        return copy(booking);
      },
    },

    // The line for sold-out tiers. A person at the front is OFFERED a seat: the seat is counted in
    // `sold` straight away, so nobody else can buy it while the offer lasts. Every operation below checks
    // and changes in one step, like the booking operations above.
    waitlist: {
      // Throws DUPLICATE_WAITLIST (nothing changed) if the person is already waiting or holding an offer.
      async join(entry) {
        for (const other of waitlist.rows.values()) {
          if (other.tierId === entry.tierId && other.userId === entry.userId && activeInLine(other)) {
            throw new DomainError('DUPLICATE_WAITLIST', 'Already on the waitlist');
          }
        }
        return copy(waitlist.insert({ ...entry, order: waitlist.rows.size }));
      },
      get: async (id) => copy(waitlist.rows.get(id)),
      listForUser: async (userId) => [...waitlist.rows.values()].filter((e) => e.userId === userId).map(copy),
      // People still waiting for a tier, in line order (first = next to be offered a seat).
      listWaiting: async (tierId) => [...waitlist.rows.values()].filter((e) => e.tierId === tierId && e.status === 'waiting').sort((a, b) => a.order - b.order).map(copy),
      listOffersDue: async (nowIso) => [...waitlist.rows.values()].filter((e) => e.status === 'offered' && e.offerExpiresAt <= nowIso).map(copy),
      listTiersWithWaiting: async () => [...new Set([...waitlist.rows.values()].filter((e) => e.status === 'waiting').map((e) => e.tierId))],

      // Offers one free seat to the first person waiting: takes the seat and marks the entry in one step.
      // Returns the entry, or null if nobody is waiting or no seat is free.
      async offerNext(tierId, { offeredAt, offerExpiresAt }) {
        const tier = tiers.rows.get(tierId);
        if (!tier || tier.sold + 1 > tier.capacity) return null;
        const next = [...waitlist.rows.values()].filter((e) => e.tierId === tierId && e.status === 'waiting').sort((a, b) => a.order - b.order)[0];
        if (!next) return null;
        tier.sold += 1;
        Object.assign(next, { status: 'offered', offeredAt, offerExpiresAt });
        return copy(next);
      },

      // An offer that ran out: marks it expired and gives the held seat back. Null if it is not an
      // offer that has run out (already accepted, left, or not yet due), so the seat is released once.
      async expireOffer(id, nowIso) {
        const entry = waitlist.rows.get(id);
        if (!entry || entry.status !== 'offered' || entry.offerExpiresAt > nowIso) return null;
        entry.status = 'expired';
        tiers.rows.get(entry.tierId).sold -= 1;
        return copy(entry);
      },

      // Accepting: marks the entry accepted and saves the booking for the seat that is ALREADY held (no
      // second seat is taken). Null if the offer is gone or ran out.
      async acceptOffer(id, booking, nowIso) {
        const entry = waitlist.rows.get(id);
        if (!entry || entry.status !== 'offered' || entry.offerExpiresAt <= nowIso) return null;
        const stored = bookings.insert(booking); // may throw (duplicate reference) before anything changes
        Object.assign(entry, { status: 'accepted', bookingId: stored.id });
        return copy(stored);
      },

      // Leaving the line. A person who held an offer gives the seat back. Null if already finished.
      async leave(id) {
        const entry = waitlist.rows.get(id);
        if (!entry || !activeInLine(entry)) return null;
        const wasOffered = entry.status === 'offered';
        entry.status = 'cancelled';
        if (wasOffered) tiers.rows.get(entry.tierId).sold -= 1;
        return { entry: copy(entry), releasedSeat: wasOffered };
      },
    },
  };
}
