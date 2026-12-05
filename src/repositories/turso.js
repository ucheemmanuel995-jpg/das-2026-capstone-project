
import { DomainError } from '../domain/errors.js';

// Convert database rows into the same objects returned by sqlite.js.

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
  const entry = {
    id: row.id,
    tierId: row.tier_id,
    userId: row.user_id,
    status: row.status,
    createdAt: row.created_at,
  };

  if (row.offered_at !== null) entry.offeredAt = row.offered_at;
  if (row.offer_expires_at !== null) {
    entry.offerExpiresAt = row.offer_expires_at;
  }
  if (row.booking_id !== null) entry.bookingId = row.booking_id;

  return entry;
}

// Translate database constraint errors into application domain errors.

function translate(error, name) {
  const message = String(error?.message ?? '');

  if (message.includes('UNIQUE constraint failed: users.email')) {
    return new DomainError('DUPLICATE_EMAIL', `${name} email already exists`);
  }

  if (message.includes('UNIQUE constraint failed: bookings.reference')) {
    return new DomainError(
      'DUPLICATE_REFERENCE',
      `${name} reference already exists`,
    );
  }

  if (message.includes('UNIQUE constraint failed: waitlist_entries.tier_id')) {
    return new DomainError(
      'DUPLICATE_WAITLIST',
      'Already on the waitlist',
    );
  }

  if (/UNIQUE constraint failed: \w+\.id|PRIMARY KEY/.test(message)) {
    return new DomainError('DUPLICATE_ID', `${name} id already exists`);
  }

  return error;
}

// Asynchronous database query helpers.

export function createTursoRepository(db) {
  let writeTail = Promise.resolve();

  async function withWriteLock(work) {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const previous = writeTail;
    writeTail = previous.then(() => gate);
    await previous;

    try {
      return await work();
    } finally {
      release();
    }
  }

  async function executeWithBusyRetry(statement, args) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        return await db.execute({ sql: statement, args });
      } catch (error) {
        if (!String(error?.message ?? '').includes('SQLITE_BUSY') || attempt === 19) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
  }

  async function run(sql, args = [], client = db) {
    const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql);
    if (client === db && isWrite) {
      return withWriteLock(() => executeWithBusyRetry(sql, args));
    }
    return client.execute({ sql, args });
  }

  async function get(sql, args = [], client = db) {
    const result = await run(sql, args, client);
    return result.rows[0];
  }

  async function all(sql, args = [], client = db) {
    const result = await run(sql, args, client);
    return result.rows;
  }

  // Write transactions use BEGIN IMMEDIATE semantics.
  async function transaction(work) {
    return withWriteLock(async () => {
      let tx;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          tx = await db.transaction('write');
          break;
        } catch (error) {
          if (!String(error?.message ?? '').includes('SQLITE_BUSY') || attempt === 19) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }

      try {
        const result = await work(tx);
        await tx.commit();
        return result;
      } catch (error) {
        await tx.rollback();
        throw error;
      }
    });
  }

  const eventWithTiers = async (row, client = db) => {
    const tiers = await all(
      'SELECT id FROM ticket_tiers WHERE event_id = ? ORDER BY rowid',
      [row.id],
      client,
    );

    return eventFrom(row, tiers.map((tier) => tier.id));
  };

  const bookingOrUndefined = (row) => (row ? bookingFrom(row) : undefined);

  async function insertBookingRow(booking, client) {
    await run('INSERT OR IGNORE INTO users (id) VALUES (?)', [booking.userId], client);
    await run(
      `INSERT INTO bookings
       (id, reference, user_id, tier_id, quantity, amount_cents, status, payment_id, paid_at,
        created_at, expires_at, cancel_reason, refund_cents, refund_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        booking.id,
        booking.reference,
        booking.userId,
        booking.tierId,
        booking.quantity,
        booking.amountCents,
        booking.status,
        booking.paymentId ?? null,
        booking.paidAt ?? null,
        booking.createdAt,
        booking.expiresAt ?? null,
        booking.cancelReason ?? null,
        booking.refundCents ?? null,
        booking.refundId ?? null,
      ],
      client,
    );
  }

  // Repository methods.

  return {
    users: {
      async create(user) {
        try {
          await run(
            `INSERT INTO users
             (id, email, name, role, password_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              user.id,
              user.email ?? null,
              user.name ?? null,
              user.role,
              user.passwordHash ?? null,
              user.createdAt ?? new Date().toISOString(),
            ],
          );
        } catch (error) {
          throw translate(error, 'User');
        }

        return userFrom(await get(
          'SELECT * FROM users WHERE id = ?',
          [user.id],
        ));
      },

      async get(id) {
        const row = await get(
          'SELECT * FROM users WHERE id = ?',
          [id],
        );

        return row ? userFrom(row) : undefined;
      },

      async getByEmail(email) {
        const row = await get(
          'SELECT * FROM users WHERE email = ?',
          [email],
        );

        return row ? userFrom(row) : undefined;
      },
    },

    events: {
      async create(event) {
        try {
          await transaction(async (tx) => {
            await run(
              'INSERT OR IGNORE INTO users (id) VALUES (?)',
              [event.organizerId],
              tx,
            );

            await run(
              `INSERT INTO events
               (id, organizer_id, title, city, venue, starts_at, status)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [
                event.id,
                event.organizerId,
                event.title,
                event.city,
                event.venue ?? '',
                event.startsAt,
                event.status,
              ],
              tx,
            );
          });
        } catch (error) {
          throw translate(error, 'Event');
        }

        return eventWithTiers(
          await get('SELECT * FROM events WHERE id = ?', [event.id]),
        );
      },

      async get(id) {
        const row = await get(
          'SELECT * FROM events WHERE id = ?',
          [id],
        );

        return row ? eventWithTiers(row) : undefined;
      },

      async update(event) {
        const result = await run(
          `UPDATE events
           SET title = ?, city = ?, venue = ?, starts_at = ?, status = ?
           WHERE id = ?`,
          [
            event.title,
            event.city,
            event.venue ?? '',
            event.startsAt,
            event.status,
            event.id,
          ],
        );

        if (result.rowsAffected === 0) {
          throw new DomainError('NOT_FOUND', 'Event not found');
        }

        return eventWithTiers(
          await get('SELECT * FROM events WHERE id = ?', [event.id]),
        );
      },

      async list(filter = () => true) {
        const events = await all('SELECT * FROM events ORDER BY rowid');
        const tierRows = await all(
          'SELECT id, event_id FROM ticket_tiers ORDER BY rowid',
        );

        const tierIds = new Map();

        for (const tier of tierRows) {
          if (!tierIds.has(tier.event_id)) {
            tierIds.set(tier.event_id, []);
          }

          tierIds.get(tier.event_id).push(tier.id);
        }

        return events
          .map((row) => eventFrom(row, tierIds.get(row.id) ?? []))
          .filter(filter);
      },
    },

    tiers: {
      async create(tier) {
        try {
          await run(
            `INSERT INTO ticket_tiers
             (id, event_id, name, price_cents, capacity, sold)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              tier.id,
              tier.eventId,
              tier.name,
              tier.priceCents,
              tier.capacity,
              tier.sold ?? 0,
            ],
          );
        } catch (error) {
          throw translate(error, 'Ticket tier');
        }

        return tierFrom(
          await get('SELECT * FROM ticket_tiers WHERE id = ?', [tier.id]),
        );
      },

      async get(id) {
        const row = await get(
          'SELECT * FROM ticket_tiers WHERE id = ?',
          [id],
        );

        return row ? tierFrom(row) : undefined;
      },

      async update(tier) {
        const result = await run(
          `UPDATE ticket_tiers
           SET name = ?, price_cents = ?, capacity = ?
           WHERE id = ?`,
          [tier.name, tier.priceCents, tier.capacity, tier.id],
        );

        if (result.rowsAffected === 0) {
          throw new DomainError('NOT_FOUND', 'Ticket tier not found');
        }

        return tierFrom(
          await get('SELECT * FROM ticket_tiers WHERE id = ?', [tier.id]),
        );
      },

      async list(filter = () => true) {
        return (await all('SELECT * FROM ticket_tiers ORDER BY rowid'))
          .map(tierFrom)
          .filter(filter);
      },

      async listByEvent(eventId) {
        return (await all(
          'SELECT * FROM ticket_tiers WHERE event_id = ? ORDER BY rowid',
          [eventId],
        )).map(tierFrom);
      },
    },

    bookings: {
      async create(booking) {
        try {
          await transaction((tx) => insertBookingRow(booking, tx));
        } catch (error) {
          throw translate(error, 'Booking');
        }

        return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [booking.id]));
      },

      async get(id) {
        return bookingOrUndefined(await get('SELECT * FROM bookings WHERE id = ?', [id]));
      },

      async getByReference(reference) {
        return bookingOrUndefined(
          await get('SELECT * FROM bookings WHERE reference = ?', [reference]),
        );
      },

      async update(booking) {
        const current = await get('SELECT * FROM bookings WHERE id = ?', [booking.id]);
        if (!current) throw new DomainError('NOT_FOUND', 'Booking not found');
        if (current.reference !== booking.reference) {
          throw new Error('Booking reference cannot be changed');
        }

        await run(
          `UPDATE bookings
           SET status = ?, payment_id = ?, paid_at = ?, refund_cents = ?, refund_id = ?
           WHERE id = ?`,
          [
            booking.status,
            booking.paymentId ?? null,
            booking.paidAt ?? null,
            booking.refundCents ?? null,
            booking.refundId ?? null,
            booking.id,
          ],
        );

        return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [booking.id]));
      },

      async list(filter = () => true) {
        return (await all('SELECT * FROM bookings ORDER BY rowid')).map(bookingFrom).filter(filter);
      },

      // Takes the seats and saves the booking in ONE write transaction.
      // The UPDATE checks "is there room?" and takes the seats in a single statement,
      // so two buyers can never both get the last seat. 0 rows changed = no room.
      async createReservingSeats(booking) {
        try {
          return await transaction(async (tx) => {
            const taken = await run(
              'UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity',
              [booking.quantity, booking.tierId, booking.quantity],
              tx,
            );
            if (taken.rowsAffected === 0) return null; // no room (or no such tier)

            await insertBookingRow(booking, tx); // if this throws, the rollback returns the seats
            return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [booking.id], tx));
          });
        } catch (error) {
          throw translate(error, 'Booking');
        }
      },

      // Moves a booking from `from` to `to` AND gives its seats back in one transaction.
      // Null if it was no longer in `from`, so the seats are released exactly once.
      async cancelReleasingSeats(
        id,
        { from = 'pending', to = 'cancelled', reason, refundCents } = {},
      ) {
        return transaction(async (tx) => {
          const moved = await run(
            `UPDATE bookings
             SET status = ?,
                 cancel_reason = COALESCE(?, cancel_reason),
                 refund_cents = COALESCE(?, refund_cents)
             WHERE id = ? AND status = ?`,
            [to, reason ?? null, refundCents ?? null, id, from],
            tx,
          );
          if (moved.rowsAffected === 0) return null;

          await run(
            `UPDATE ticket_tiers
             SET sold = sold - (SELECT quantity FROM bookings WHERE id = ?)
             WHERE id = (SELECT tier_id FROM bookings WHERE id = ?)`,
            [id, id],
            tx,
          );
          return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [id], tx));
        });
      },

      // Only a booking that is still 'paid' can become 'checked_in'. One statement, so two
      // simultaneous scans change exactly one row.
      async checkIn(id, { checkedInAt, checkedInBy }) {
        const result = await run(
          `UPDATE bookings
           SET status = 'checked_in', checked_in_at = ?, checked_in_by = ?
           WHERE id = ? AND status = 'paid'`,
          [checkedInAt, checkedInBy, id],
        );
        if (result.rowsAffected === 0) return null;
        return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [id]));
      },

      async listExpired(nowIso) {
        return (await all(
          `SELECT * FROM bookings
           WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ?
           ORDER BY rowid`,
          [nowIso],
        )).map(bookingFrom);
      },

      async transitionStatus(id, from, to, { paymentId, paidAt } = {}) {
        const result = await run(
          `UPDATE bookings
           SET status = ?, payment_id = COALESCE(?, payment_id), paid_at = COALESCE(?, paid_at)
           WHERE id = ? AND status = ?`,
          [to, paymentId ?? null, paidAt ?? null, id, from],
        );
        if (result.rowsAffected === 0) return null;
        return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [id]));
      },
    },

    waitlist: {
      async join(entry) {
        try {
          await transaction(async (tx) => {
            await run('INSERT OR IGNORE INTO users (id) VALUES (?)', [entry.userId], tx);
            await run(
              `INSERT INTO waitlist_entries (id, tier_id, user_id, status, created_at)
               VALUES (?, ?, ?, ?, ?)`,
              [entry.id, entry.tierId, entry.userId, entry.status, entry.createdAt],
              tx,
            );
          });
        } catch (error) {
          throw translate(error, 'Waitlist entry');
        }

        return entryFrom(await get('SELECT * FROM waitlist_entries WHERE id = ?', [entry.id]));
      },

      async get(id) {
        const row = await get('SELECT * FROM waitlist_entries WHERE id = ?', [id]);
        return row ? entryFrom(row) : undefined;
      },

      async listForUser(userId) {
        return (await all(
          'SELECT * FROM waitlist_entries WHERE user_id = ? ORDER BY seq',
          [userId],
        )).map(entryFrom);
      },

      async listWaiting(tierId) {
        return (await all(
          "SELECT * FROM waitlist_entries WHERE tier_id = ? AND status = 'waiting' ORDER BY seq",
          [tierId],
        )).map(entryFrom);
      },

      async listOffersDue(nowIso) {
        return (await all(
          "SELECT * FROM waitlist_entries WHERE status = 'offered' AND offer_expires_at <= ? ORDER BY seq",
          [nowIso],
        )).map(entryFrom);
      },

      async listTiersWithWaiting() {
        return (await all(
          "SELECT DISTINCT tier_id FROM waitlist_entries WHERE status = 'waiting'",
        )).map((row) => row.tier_id);
      },

      // Takes one free seat and gives it to the first person waiting, in ONE transaction.
      async offerNext(tierId, { offeredAt, offerExpiresAt }) {
        return transaction(async (tx) => {
          const next = await get(
            `SELECT id FROM waitlist_entries
             WHERE tier_id = ? AND status = 'waiting' ORDER BY seq LIMIT 1`,
            [tierId],
            tx,
          );
          if (!next) return null;

          const seat = await run(
            'UPDATE ticket_tiers SET sold = sold + 1 WHERE id = ? AND sold + 1 <= capacity',
            [tierId],
            tx,
          );
          if (seat.rowsAffected === 0) return null; // no free seat

          await run(
            `UPDATE waitlist_entries
             SET status = 'offered', offered_at = ?, offer_expires_at = ?
             WHERE id = ? AND status = 'waiting'`,
            [offeredAt, offerExpiresAt, next.id],
            tx,
          );
          return entryFrom(await get('SELECT * FROM waitlist_entries WHERE id = ?', [next.id], tx));
        });
      },

      async expireOffer(id, nowIso) {
        return transaction(async (tx) => {
          const expired = await run(
            `UPDATE waitlist_entries SET status = 'expired'
             WHERE id = ? AND status = 'offered' AND offer_expires_at <= ?`,
            [id, nowIso],
            tx,
          );
          if (expired.rowsAffected === 0) return null;

          const entry = await get('SELECT * FROM waitlist_entries WHERE id = ?', [id], tx);
          await run('UPDATE ticket_tiers SET sold = sold - 1 WHERE id = ?', [entry.tier_id], tx);
          return entryFrom(entry);
        });
      },

      async acceptOffer(id, booking, nowIso) {
        try {
          return await transaction(async (tx) => {
            const accepted = await run(
              `UPDATE waitlist_entries SET status = 'accepted'
               WHERE id = ? AND status = 'offered' AND offer_expires_at > ?`,
              [id, nowIso],
              tx,
            );
            if (accepted.rowsAffected === 0) return null;

            // The seat is already counted in `sold`; a failure here rolls the entry back too.
            await insertBookingRow(booking, tx);
            await run('UPDATE waitlist_entries SET booking_id = ? WHERE id = ?', [booking.id, id], tx);
            return bookingFrom(await get('SELECT * FROM bookings WHERE id = ?', [booking.id], tx));
          });
        } catch (error) {
          throw translate(error, 'Booking');
        }
      },

      async leave(id) {
        return transaction(async (tx) => {
          const before = await get('SELECT * FROM waitlist_entries WHERE id = ?', [id], tx);
          if (!before) return null;

          const left = await run(
            `UPDATE waitlist_entries SET status = 'cancelled'
             WHERE id = ? AND status IN ('waiting', 'offered')`,
            [id],
            tx,
          );
          if (left.rowsAffected === 0) return null;

          const wasOffered = before.status === 'offered';
          if (wasOffered) {
            await run('UPDATE ticket_tiers SET sold = sold - 1 WHERE id = ?', [before.tier_id], tx);
          }
          return {
            entry: entryFrom(await get('SELECT * FROM waitlist_entries WHERE id = ?', [id], tx)),
            releasedSeat: wasOffered,
          };
        });
      },
    },

    close() {
      db.close();
    },
  };
}
