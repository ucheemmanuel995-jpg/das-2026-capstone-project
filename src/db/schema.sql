-- The database enforces the rules that must never be broken, even if the JavaScript has a bug.
-- Every statement is IF NOT EXISTS, so running this file again is harmless.
-- Money is whole cents (INTEGER). Dates are ISO-8601 text.

CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  email      TEXT UNIQUE,
  role       TEXT NOT NULL DEFAULT 'attendee' CHECK (role IN ('organizer', 'attendee', 'staff')),
  password_hash TEXT, -- scrypt hash (never the password). NULL for rows made before login existed
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS events (
  id           TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL REFERENCES users (id),
  title        TEXT NOT NULL CHECK (length(trim(title)) > 0),
  city         TEXT NOT NULL CHECK (length(trim(city)) > 0),
  venue        TEXT NOT NULL DEFAULT '',
  starts_at    TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ticket_tiers (
  id          TEXT PRIMARY KEY,
  event_id    TEXT NOT NULL REFERENCES events (id),
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  capacity    INTEGER NOT NULL CHECK (capacity >= 1),
  sold        INTEGER NOT NULL DEFAULT 0,
  -- The last line of defence against overselling: no statement can ever leave sold outside 0..capacity.
  CHECK (sold >= 0 AND sold <= capacity)
);

CREATE TABLE IF NOT EXISTS bookings (
  id           TEXT PRIMARY KEY,
  reference    TEXT NOT NULL UNIQUE,
  user_id      TEXT NOT NULL REFERENCES users (id),
  tier_id      TEXT NOT NULL REFERENCES ticket_tiers (id),
  quantity     INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  status       TEXT NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'paid', 'cancelled', 'refunded', 'checked_in')),
  payment_id   TEXT,
  paid_at      TEXT,
  created_at   TEXT NOT NULL,
  expires_at   TEXT,             -- pending bookings only: the seat hold ends here
  cancel_reason TEXT CHECK (cancel_reason IN ('customer', 'expired')),
  refund_cents INTEGER CHECK (refund_cents >= 0),
  refund_id    TEXT,
  checked_in_at TEXT,
  checked_in_by TEXT
);

-- One row per person waiting for a seat in a sold-out tier. `seq` is the line: lower = earlier.
-- An 'offered' entry means a seat is being HELD for that person (it is counted in ticket_tiers.sold).
CREATE TABLE IF NOT EXISTS waitlist_entries (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  id               TEXT NOT NULL UNIQUE,
  tier_id          TEXT NOT NULL REFERENCES ticket_tiers (id),
  user_id          TEXT NOT NULL REFERENCES users (id),
  status           TEXT NOT NULL CHECK (status IN ('waiting', 'offered', 'accepted', 'expired', 'cancelled')),
  created_at       TEXT NOT NULL,
  offered_at       TEXT,
  offer_expires_at TEXT,
  booking_id       TEXT REFERENCES bookings (id)
);
-- A person can be in a tier's line (waiting or holding an offer) only once, even if two requests race.
CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_active ON waitlist_entries (tier_id, user_id) WHERE status IN ('waiting', 'offered');
CREATE INDEX IF NOT EXISTS idx_waitlist_line ON waitlist_entries (tier_id, status, seq);

CREATE INDEX IF NOT EXISTS idx_events_status    ON events (status);
CREATE INDEX IF NOT EXISTS idx_tiers_event      ON ticket_tiers (event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_user    ON bookings (user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_tier    ON bookings (tier_id);
