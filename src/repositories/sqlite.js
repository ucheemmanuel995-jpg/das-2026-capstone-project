// SQLite repository: same methods as memory.js, so the services do not change.
//
// Every query uses placeholders (?). Values are NEVER joined into the SQL text, so
// a title such as  '); DROP TABLE events; --  is stored as plain text.
//
// node:sqlite is synchronous, so the methods are `async` only to match the interface.
// Anything that must happen together (take seats AND save the booking) is done inside
// ONE transaction, with no `await` in the middle.

import { DomainError } from '../domain/errors.js';

const userFrom = (row) => ({
  id: row.id,
  email: row.email ?? undefined,
  name: row.name ?? undefined,
  role: row.role,
  passwordHash: row.password_hash ?? undefined,
  createdAt: row.created_at,
});

const eventFrom = (row, tierIds) => ({
  id: row.id,
  organizerId: row.organizer_id,
  title: row.title,
  city: row.city,
  venue: row.venue,
  startsAt: row.starts_at,
  status: row.status,
  tierIds,
});

const tierFrom = (row) => ({
  id: row.id,
  eventId: row.event_id,
  name: row.name,
  priceCents: row.price_cents,
  capacity: row.capacity,
  sold: row.sold,
});

function bookingFrom(row) {
  const booking = {
    id: row.id,
    reference: row.reference,
    userId: row.user_id,
    tierId: row.tier_id,
    quantity: row.quantity,
    amountCents: row.amount_cents,
    status: row.status,
    createdAt: row.created_at,
  };
  if (row.payment_id !== null) booking.paymentId = row.payment_id;
  if (row.paid_at !== null) booking.paidAt = row.paid_at;
  if (row.expires_at !== null) booking.expiresAt = row.expires_at;
  if (row.cancel_reason !== null) booking.cancelReason = row.cancel_reason;
  if (row.refund_cents !== null) booking.refundCents = row.refund_cents;
  if (row.refund_id !== null) booking.refundId = row.refund_id;
  if (row.checked_in_at !== null) booking.checkedInAt = row.checked_in_at;
  if (row.checked_in_by !== null) booking.checkedInBy = row.checked_in_by;
  return booking;
}

function entryFrom(row) {
  const entry = { id: row.id, tierId: row.tier_id, userId: row.user_id, status: row.status, createdAt: row.created_at };
  if (row.offered_at !== null) entry.offeredAt = row.offered_at;
  if (row.offer_expires_at !== null) entry.offerExpiresAt = row.offer_expires_at;
  if (row.booking_id !== null) entry.bookingId = row.booking_id;
  return entry;
}

// SQLite says "UNIQUE constraint failed: bookings.reference"; turn that into the repository's own error.
function translate(error, name) {
  const message = String(error?.message ?? '');
  if (message.includes('UNIQUE constraint failed: users.email')) {
    return new DomainError('DUPLICATE_EMAIL', `${name} email already exists`);
  }
  if (message.includes('UNIQUE constraint failed: bookings.reference')) {
    return new DomainError('DUPLICATE_REFERENCE', `${name} reference already exists`);
  }
  if (message.includes('UNIQUE constraint failed: waitlist_entries.tier_id')) {
    return new DomainError('DUPLICATE_WAITLIST', 'Already on the waitlist');
  }
  if (/UNIQUE constraint failed: \w+\.id|PRIMARY KEY/.test(message)) {
    return new DomainError('DUPLICATE_ID', `${name} id already exists`);
  }
  return error;
}

export function createSqliteRepository(db) {
  const sql = {
    ensureUser: db.prepare('INSERT OR IGNORE INTO users (id) VALUES (?)'),
    insertUser: db.prepare('INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    getUser: db.prepare('SELECT * FROM users WHERE id = ?'),
    getUserByEmail: db.prepare('SELECT * FROM users WHERE email = ?'),

    insertEvent: db.prepare(
      'INSERT INTO events (id, organizer_id, title, city, venue, starts_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    getEvent: db.prepare('SELECT * FROM events WHERE id = ?'),
    updateEvent: db.prepare('UPDATE events SET title = ?, city = ?, venue = ?, starts_at = ?, status = ? WHERE id = ?'),
    listEvents: db.prepare('SELECT * FROM events ORDER BY rowid'),
    tierIdsOfEvent: db.prepare('SELECT id FROM ticket_tiers WHERE event_id = ? ORDER BY rowid'),
    allTierIds: db.prepare('SELECT id, event_id FROM ticket_tiers ORDER BY rowid'),

    insertTier: db.prepare(
      'INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity, sold) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    getTier: db.prepare('SELECT * FROM ticket_tiers WHERE id = ?'),
    // `sold` is not in this statement on purpose: seats change only through the bookings operations.
    updateTier: db.prepare('UPDATE ticket_tiers SET name = ?, price_cents = ?, capacity = ? WHERE id = ?'),
    listTiers: db.prepare('SELECT * FROM ticket_tiers ORDER BY rowid'),
    listTiersOfEvent: db.prepare('SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY rowid'),

    insertBooking: db.prepare(
      `INSERT INTO bookings (id, reference, user_id, tier_id, quantity, amount_cents, status, payment_id, paid_at, created_at,
                             expires_at, cancel_reason, refund_cents, refund_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ),
    getBooking: db.prepare('SELECT * FROM bookings WHERE id = ?'),
    getBookingByReference: db.prepare('SELECT * FROM bookings WHERE reference = ?'),
    updateBooking: db.prepare('UPDATE bookings SET status = ?, payment_id = ?, paid_at = ?, refund_cents = ?, refund_id = ? WHERE id = ?'),
    // THE check-in rule, in one statement: only a booking that is still 'paid' can become 'checked_in'.
    // Two scans at once: the database runs them one after the other, so exactly one changes a row.
    checkIn: db.prepare("UPDATE bookings SET status = 'checked_in', checked_in_at = ?, checked_in_by = ? WHERE id = ? AND status = 'paid'"),
    listExpired: db.prepare("SELECT * FROM bookings WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY rowid"),
    listBookings: db.prepare('SELECT * FROM bookings ORDER BY rowid'),

    // THE overselling fix. Check ("is there room?") and change ("take the seats") are ONE statement,
    // so the database can never run another request in between. 0 changed rows = somebody else got there first.
    reserveSeats: db.prepare('UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity'),
    moveBooking: db.prepare(
      'UPDATE bookings SET status = ?, cancel_reason = COALESCE(?, cancel_reason), refund_cents = COALESCE(?, refund_cents) WHERE id = ? AND status = ?',
    ),
    releaseSeatsOf: db.prepare(
      `UPDATE ticket_tiers
          SET sold = sold - (SELECT quantity FROM bookings WHERE id = ?)
        WHERE id = (SELECT tier_id FROM bookings WHERE id = ?)`,
    ),
    transition: db.prepare(
      `UPDATE bookings
          SET status = ?, payment_id = COALESCE(?, payment_id), paid_at = COALESCE(?, paid_at)
        WHERE id = ? AND status = ?`,
    ),

    // --- waitlist
    insertEntry: db.prepare('INSERT INTO waitlist_entries (id, tier_id, user_id, status, created_at) VALUES (?, ?, ?, ?, ?)'),
    getEntry: db.prepare('SELECT * FROM waitlist_entries WHERE id = ?'),
    entriesOfUser: db.prepare('SELECT * FROM waitlist_entries WHERE user_id = ? ORDER BY seq'),
    waitingOfTier: db.prepare("SELECT * FROM waitlist_entries WHERE tier_id = ? AND status = 'waiting' ORDER BY seq"),
    firstWaiting: db.prepare("SELECT id FROM waitlist_entries WHERE tier_id = ? AND status = 'waiting' ORDER BY seq LIMIT 1"),
    offersDue: db.prepare("SELECT * FROM waitlist_entries WHERE status = 'offered' AND offer_expires_at <= ? ORDER BY seq"),
    tiersWithWaiting: db.prepare("SELECT DISTINCT tier_id FROM waitlist_entries WHERE status = 'waiting'"),
    markOffered: db.prepare(
      "UPDATE waitlist_entries SET status = 'offered', offered_at = ?, offer_expires_at = ? WHERE id = ? AND status = 'waiting'",
    ),
    expireEntry: db.prepare(
      "UPDATE waitlist_entries SET status = 'expired' WHERE id = ? AND status = 'offered' AND offer_expires_at <= ?",
    ),
    acceptEntry: db.prepare(
      "UPDATE waitlist_entries SET status = 'accepted' WHERE id = ? AND status = 'offered' AND offer_expires_at > ?",
    ),
    linkEntryBooking: db.prepare('UPDATE waitlist_entries SET booking_id = ? WHERE id = ?'),
    leaveEntry: db.prepare("UPDATE waitlist_entries SET status = 'cancelled' WHERE id = ? AND status IN ('waiting', 'offered')"),
    releaseOneSeat: db.prepare('UPDATE ticket_tiers SET sold = sold - 1 WHERE id = ?'),
  };

  // BEGIN IMMEDIATE takes the write lock at once, so two transactions cannot interleave.
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const eventWithTiers = (row) =>
    eventFrom(row, sql.tierIdsOfEvent.all(row.id).map((tier) => tier.id));

  const bookingRowToObject = (row) => (row ? bookingFrom(row) : undefined);

  function insertBookingRow(booking) {
    sql.ensureUser.run(booking.userId);
    sql.insertBooking.run(
      booking.id, booking.reference, booking.userId, booking.tierId, booking.quantity, booking.amountCents,
      booking.status, booking.paymentId ?? null, booking.paidAt ?? null, booking.createdAt,
      booking.expiresAt ?? null, booking.cancelReason ?? null, booking.refundCents ?? null, booking.refundId ?? null,
    );
  }

  return {
    users: {
      async create(user) {
        try {
          sql.insertUser.run(user.id, user.email ?? null, user.name ?? null, user.role, user.passwordHash ?? null, user.createdAt ?? new Date().toISOString());
        } catch (error) {
          throw translate(error, 'User');
        }
        return userFrom(sql.getUser.get(user.id));
      },
      async get(id) {
        const row = sql.getUser.get(id);
        return row ? userFrom(row) : undefined;
      },
      async getByEmail(email) {
        const row = sql.getUserByEmail.get(email);
        return row ? userFrom(row) : undefined;
      },
    },

    events: {
      async create(event) {
        try {
          transaction(() => {
            sql.ensureUser.run(event.organizerId); // Build 7 will create real users; until then x-user-id is enough
            sql.insertEvent.run(event.id, event.organizerId, event.title, event.city, event.venue ?? '', event.startsAt, event.status);
          });
        } catch (error) {
          throw translate(error, 'Event');
        }
        return eventWithTiers(sql.getEvent.get(event.id));
      },
      async get(id) {
        const row = sql.getEvent.get(id);
        return row ? eventWithTiers(row) : undefined;
      },
      async update(event) {
        const { changes } = sql.updateEvent.run(event.title, event.city, event.venue ?? '', event.startsAt, event.status, event.id);
        if (changes === 0) throw new DomainError('NOT_FOUND', 'Event not found');
        return eventWithTiers(sql.getEvent.get(event.id)); // tierIds come from the tiers table
      },
      async list(filter = () => true) {
        const tierIds = Map.groupBy(sql.allTierIds.all(), (tier) => tier.event_id);
        return sql.listEvents.all()
          .map((row) => eventFrom(row, (tierIds.get(row.id) ?? []).map((tier) => tier.id)))
          .filter(filter);
      },
    },

    tiers: {
      async create(tier) {
        try {
          sql.insertTier.run(tier.id, tier.eventId, tier.name, tier.priceCents, tier.capacity, tier.sold ?? 0);
        } catch (error) {
          throw translate(error, 'Ticket tier');
        }
        return tierFrom(sql.getTier.get(tier.id));
      },
      async get(id) {
        const row = sql.getTier.get(id);
        return row ? tierFrom(row) : undefined;
      },
      async update(tier) {
        const { changes } = sql.updateTier.run(tier.name, tier.priceCents, tier.capacity, tier.id);
        if (changes === 0) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        return tierFrom(sql.getTier.get(tier.id));
      },
      async list(filter = () => true) {
        return sql.listTiers.all().map(tierFrom).filter(filter);
      },
      async listByEvent(eventId) {
        return sql.listTiersOfEvent.all(eventId).map(tierFrom);
      },
    },

    bookings: {
      async create(booking) {
        try {
          transaction(() => insertBookingRow(booking));
        } catch (error) {
          throw translate(error, 'Booking');
        }
        return bookingFrom(sql.getBooking.get(booking.id));
      },
      async get(id) {
        return bookingRowToObject(sql.getBooking.get(id));
      },
      async getByReference(reference) {
        return bookingRowToObject(sql.getBookingByReference.get(reference)); // UNIQUE index: O(log n) lookup
      },
      async update(booking) {
        const current = sql.getBooking.get(booking.id);
        if (!current) throw new DomainError('NOT_FOUND', 'Booking not found');
        if (current.reference !== booking.reference) throw new Error('Booking reference cannot be changed');
        sql.updateBooking.run(
          booking.status, booking.paymentId ?? null, booking.paidAt ?? null,
          booking.refundCents ?? null, booking.refundId ?? null, booking.id,
        );
        return bookingFrom(sql.getBooking.get(booking.id));
      },
      async list(filter = () => true) {
        return sql.listBookings.all().map(bookingFrom).filter(filter);
      },

      // Takes the seats and saves the booking in one transaction. See memory.js for the contract.
      async createReservingSeats(booking) {
        try {
          return transaction(() => {
            const taken = sql.reserveSeats.run(booking.quantity, booking.tierId, booking.quantity).changes;
            if (taken === 0) return null; // no room (or no such tier): nothing was changed
            insertBookingRow(booking); // if this throws, the transaction rolls the seats back
            return bookingFrom(sql.getBooking.get(booking.id));
          });
        } catch (error) {
          throw translate(error, 'Booking');
        }
      },

      // Moves a booking from `from` (default pending) to `to` (default cancelled) AND gives its seats back in
      // one transaction. Null if it was no longer in `from`, so the seats are released exactly once.
      async cancelReleasingSeats(id, { from = 'pending', to = 'cancelled', reason, refundCents } = {}) {
        return transaction(() => {
          if (sql.moveBooking.run(to, reason ?? null, refundCents ?? null, id, from).changes === 0) return null;
          sql.releaseSeatsOf.run(id, id);
          return bookingFrom(sql.getBooking.get(id));
        });
      },

      async checkIn(id, { checkedInAt, checkedInBy }) {
        const { changes } = sql.checkIn.run(checkedInAt, checkedInBy, id);
        return changes === 0 ? null : bookingFrom(sql.getBooking.get(id));
      },

      async listExpired(nowIso) {
        return sql.listExpired.all(nowIso).map(bookingFrom);
      },

      async transitionStatus(id, from, to, { paymentId, paidAt } = {}) {
        const { changes } = sql.transition.run(to, paymentId ?? null, paidAt ?? null, id, from);
        return changes === 0 ? null : bookingFrom(sql.getBooking.get(id));
      },
    },

    waitlist: {
      async join(entry) {
        try {
          transaction(() => {
            sql.ensureUser.run(entry.userId);
            sql.insertEntry.run(entry.id, entry.tierId, entry.userId, entry.status, entry.createdAt);
          });
        } catch (error) {
          throw translate(error, 'Waitlist entry');
        }
        return entryFrom(sql.getEntry.get(entry.id));
      },
      async get(id) {
        const row = sql.getEntry.get(id);
        return row ? entryFrom(row) : undefined;
      },
      async listForUser(userId) {
        return sql.entriesOfUser.all(userId).map(entryFrom);
      },
      async listWaiting(tierId) {
        return sql.waitingOfTier.all(tierId).map(entryFrom);
      },
      async listOffersDue(nowIso) {
        return sql.offersDue.all(nowIso).map(entryFrom);
      },
      async listTiersWithWaiting() {
        return sql.tiersWithWaiting.all().map((row) => row.tier_id);
      },

      // Takes one free seat and gives it to the first person waiting: ONE transaction, so the seat can
      // never be taken by somebody else in between (reserveSeats only succeeds if there is room).
      async offerNext(tierId, { offeredAt, offerExpiresAt }) {
        return transaction(() => {
          const next = sql.firstWaiting.get(tierId);
          if (!next) return null;
          if (sql.reserveSeats.run(1, tierId, 1).changes === 0) return null; // no free seat
          sql.markOffered.run(offeredAt, offerExpiresAt, next.id);
          return entryFrom(sql.getEntry.get(next.id));
        });
      },

      async expireOffer(id, nowIso) {
        return transaction(() => {
          if (sql.expireEntry.run(id, nowIso).changes === 0) return null;
          const entry = sql.getEntry.get(id);
          sql.releaseOneSeat.run(entry.tier_id);
          return entryFrom(entry);
        });
      },

      async acceptOffer(id, booking, nowIso) {
        try {
          return transaction(() => {
            if (sql.acceptEntry.run(id, nowIso).changes === 0) return null;
            insertBookingRow(booking); // the seat is already counted in `sold`; a failure rolls the entry back too
            sql.linkEntryBooking.run(booking.id, id);
            return bookingFrom(sql.getBooking.get(booking.id));
          });
        } catch (error) {
          throw translate(error, 'Booking');
        }
      },

      async leave(id) {
        return transaction(() => {
          const before = sql.getEntry.get(id);
          if (!before || sql.leaveEntry.run(id).changes === 0) return null;
          const wasOffered = before.status === 'offered';
          if (wasOffered) sql.releaseOneSeat.run(before.tier_id);
          return { entry: entryFrom(sql.getEntry.get(id)), releasedSeat: wasOffered };
        });
      },
    },

    close() {
      db.close();
    },
  };
}
