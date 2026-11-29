# Architecture

Designed in Build 3, implemented in Build 4, extended in Builds 5 to 9 (see the sections at the end).

## Layers

```mermaid
flowchart TB
  routes[HTTP routes] --> services[Services]
  services --> rules[Domain rules]
  services --> repositories[Repositories]
  repositories --> data[(Data store)]
```

- **Routes** may translate HTTP requests and responses; they may not contain business rules or access data directly.
- **Services** may coordinate domain rules and repositories; they may not depend on HTTP details or call routes.
- **Domain rules** may validate and apply business rules; they may not perform I/O or depend on services, repositories, or routes.
- **Repositories** may read and write data; they may not make business decisions or call services, rules, or routes.
- **Data store** holds persisted data; it may not call application layers.

Calls only go **down**: routes call services, services call domain rules and repositories, nothing calls upwards. A service never imports a repository: it receives one as an argument, and `src/compose.js` is the single place where the pieces are wired together.

### Where each layer lives (Build 4)

| Layer | Files |
|---|---|
| Routes | `src/http/router.js`, `src/http/app.js` (HTTP plumbing, error shape, static files), `src/http/apiRoutes.js` (the REST endpoints) |
| Services | `src/services/eventService.js`, `src/services/bookingService.js` (+ `validation.js`, `domainStore.js` helpers) |
| Domain rules | `src/domain/` (`inventory.js`, `eventSearch.js`, `sorting.js`, `bookingStateMachine.js`, `errors.js`, `ids.js`, `waitlistQueue.js`) |
| Repositories | `src/repositories/memory.js` and `src/repositories/sqlite.js` (same methods; the server uses SQLite, most tests run on both), `src/db/schema.sql` and `src/db/connection.js` |
| Outside the layers | `src/lib/mockPaymentGateway.js` (a pretend payment provider, passed to the booking service as an argument), `src/compose.js` (wiring), `src/server.js`, `src/config.js` |

How a service reuses a domain rule without copying it: it loads the few rows the rule needs from the repository into a throw-away store (`domainStore.js`), runs the rule (for example `bookTickets`), and saves what changed back through the repository. If the rule throws, nothing is saved.

### Atomic operations (Build 5)

A service must never do "read the tier, check the seats, write the tier": two requests can both read "1 seat left". So whatever has to be checked and changed together is a single repository operation that says whether it won:

| Operation | What it does in one step | Returns |
|---|---|---|
| `bookings.createReservingSeats(booking)` | takes the seats (`UPDATE ... WHERE sold + ? <= capacity`) and saves the booking | the booking, or `null` if there were not enough seats |
| `bookings.cancelReleasingSeats(id)` | cancels a booking that is still `pending` and gives its seats back | the booking, or `null` if it was no longer pending |
| `bookings.transitionStatus(id, from, to, ...)` | changes the status only if it is still `from` | the booking, or `null` |

`tiers.update()` never writes `sold`; seats change only through these operations. The database also has `CHECK (sold >= 0 AND sold <= capacity)` as a last line of defence.

The HTTP status for each error code is chosen in one place, `STATUS_BY_CODE` in `src/http/app.js`.

## Data model

```mermaid
erDiagram
  USERS ||--o{ EVENTS : organizes
  USERS ||--o{ BOOKINGS : makes
  USERS ||--o{ WAITLIST_ENTRIES : waits
  TICKET_TIERS ||--o{ WAITLIST_ENTRIES : has
  EVENTS ||--o{ TICKET_TIERS : offers
  TICKET_TIERS ||--o{ BOOKINGS : reserves

  USERS {
    string id PK
    string name
    string email
    string role
    string password_hash
  }
  EVENTS {
    string id PK
    string organizer_id FK
    string title
    string city
    string venue
    datetime starts_at
    string status
  }
  TICKET_TIERS {
    string id PK
    string event_id FK
    string name
    integer price_cents
    integer capacity
    integer sold
  }
  BOOKINGS {
    string id PK
    string user_id FK
    string tier_id FK
    string reference
    integer quantity
    integer amount_cents
    string status
    datetime created_at
    datetime expires_at
    string cancel_reason
    integer refund_cents
    string refund_id
    datetime checked_in_at
  }
  WAITLIST_ENTRIES {
    integer seq PK
    string id
    string tier_id FK
    string user_id FK
    string status
    datetime offer_expires_at
  }
```

## Booking life cycle

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> paid
  pending --> cancelled
  paid --> checked_in
  paid --> refunded
  paid --> cancelled
  cancelled --> [*]
  refunded --> [*]
  checked_in --> [*]
```

A pending booking also leaves through `cancelled` with `cancel_reason = 'expired'` (the hold ran out). A paid booking that is cancelled ends as `refunded` when money is returned and `cancelled` when none is due.

## Builds 6 to 9

### Who may do what (Build 7)

Routes find out who is asking (`src/http/guards.js` turns `Authorization: Bearer` into an **actor** `{ id, role }`, reading the role from the database, not from the token). Services receive that actor and decide what it may do (`requireRole`, ownership checks). So a rule such as "only the owner can read a booking" is written once, in a service, and holds however the service is reached.

### Time (Build 8)

No rule calls `new Date()`. Services receive a **clock** (`src/lib/clock.js`); tests pass a fake one and move it. Two jobs depend on it: unpaid bookings expire after the hold, and waitlist offers expire after the offer time. `src/jobs/maintenance.js` does both and is started by `src/server.js` with a timer; tests call `maintenance.run()` directly.

More atomic repository operations (each checks and changes in one step and says whether it won):

| Operation | What it does in one step |
|---|---|
| `bookings.cancelReleasingSeats(id, { from, to, reason, refundCents })` | moves a booking from `from` to `to` and gives its seats back; `null` if it was no longer in `from`. Used for customer cancels, refunds and expiry |
| `waitlist.offerNext(tierId, ...)` | takes one free seat (`sold + 1`) and marks the first waiting person as offered. The seat is **held**: it counts as sold |
| `waitlist.expireOffer(id, now)` | ends an offer that ran out and gives the held seat back, once |
| `waitlist.acceptOffer(id, booking, now)` | marks the entry accepted and saves the booking for the seat that is already held (no second seat is taken) |
| `waitlist.leave(id)` | leaves the line; gives the seat back if an offer was held |
| `bookings.checkIn(id, ...)` | `UPDATE ... WHERE status = 'paid'`: only a paid booking becomes checked in |

While anyone is waiting for a tier, ordinary bookings of that tier are refused (`SOLD_OUT`): freed seats belong to the line, so a fast stranger cannot jump it.

Refunds: the booking service first wins the status change (compare-and-set, so only one request can refund), then asks the payment gateway to refund. If the gateway fails after that, the booking is already cancelled; it is logged and has no `refund_id` (a known limit, see `docs/ai-log.md`).

### Tickets and check-in (Build 9)

```mermaid
flowchart LR
  pay[Booking paid] --> code["ticketCode = v1.payload.HMAC(TICKET_SECRET)"]
  code --> qr["QR code (public/js/qr.js)"]
  qr --> scan[Staff scan: POST /api/checkin]
  scan --> verify{signature genuine?}
  verify -- no --> invalid[INVALID_TICKET]
  verify -- yes --> state{booking still paid?}
  state -- "refunded / cancelled" --> rejected[TICKET_CANCELLED]
  state -- "already checked in" --> dup[DUPLICATE_SCAN + first time]
  state -- paid --> atomic["UPDATE ... WHERE status = 'paid'"]
  atomic --> admitted[admitted, time and staff recorded]
```

The code proves only that the server made it; whether it still admits anyone is decided from the booking's current status at scan time. The single `UPDATE ... WHERE status = 'paid'` is what makes two simultaneous scans admit exactly one person.

HTTP hardening (`src/http/securityHeaders.js`, `src/lib/rateLimit.js`): every response carries a Content-Security-Policy that allows only our own scripts and styles (no inline), and login, signup and check-in are limited per IP.
