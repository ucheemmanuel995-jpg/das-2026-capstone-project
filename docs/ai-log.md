# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.
"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)
- **What I asked:**
- **What came back:**
- **What was wrong (or "nothing"):**

### Prompt 2:
- **What I asked:**
- **What came back:**
- **What was wrong (or "nothing"):**

## Builds 1 to 3: audit before Build 4

### Prompt 1: "Verify Builds 1-3 against the original requirements, then build Build 4" (combined brief)
- **What I asked:** Inspect the existing project, find what differs from the Build 1-3 requirements, fix only that, then implement Build 4.
- **What came back:** An audit (43 tests already passing) and targeted fixes.
- **What was wrong (or "nothing"):** (1) `ids.js` exported `referenceCode()` but the requirement is `newReference()`: renamed, old name kept as an alias. (2) `Queue.size` was a getter but the requirement lists a `size()` method: changed, and the two callers and the test updated. (3) `createEvent` accepted `startsAt: null` or `0` as a valid date (1970) and coerced a non-text `venue` with `String()`: now `VALIDATION`. (4) `app.js` turned every `DomainError` into HTTP 400, so `NOT_FOUND`, `SOLD_OUT` and others had the wrong status: added one `STATUS_BY_CODE` table. (5) `app.js` built the request body with `text += chunk`, which can corrupt a multi-byte character split across two chunks, and had no size limit: now decodes once from a `Buffer` and answers 413 over 1,000,000 bytes (a test sends 20,000 repetitions of a multi-byte string). (6) S04's acceptance criteria were never written in `docs/build-2.md`: not invented; proposals are in `docs/s04-proposed-criteria.md`. (7) `src/http/async.mjs` is a scratch file that waits 10 seconds and logs on import; nothing imports it. I left it alone because it is not mine to delete. (8) Every tracked file shows as modified in `git status`, but only because of CRLF line endings; there are no content changes. I preserved CRLF in the files I edited.

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)
- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script, and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration, and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. Added a regression test proving static requests cannot escape `public/`.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)
- **What I asked:** An in-memory repository, event and booking services, a mock payment gateway, the REST routes, curl examples, and API tests against a real server.
- **What came back:** `src/repositories/memory.js`, `src/services/{eventService,bookingService,validation,domainStore}.js`, `src/lib/mockPaymentGateway.js`, `src/http/apiRoutes.js`, `src/compose.js`, `docs/api-examples.md` and `test/api.test.js` (plus unit tests).
- **What was wrong (or "nothing"):** (1) The domain rules (`bookTickets`, `cancelBooking`...) work on a synchronous in-memory `store` Map, but the repository is async. Rather than copy the rules, services load the needed rows into a throw-away store, run the rule, and save the result. (2) My first test file did not get written (a `pkill -f` matched my own shell command and killed it), so I wrote it again. (3) The tests passed first time, which proved nothing, so I broke seven rules on purpose (skip the owner check, charge before checking the state, never release seats, allow cancelling a paid booking, list drafts, wrong decline status, repository handing out shared objects). Six were caught; the seventh (shared objects) was not, so I added `test/memoryRepository.test.js`, and it is now caught too. (4) The first documented response for an empty title was wrong: the date check runs before the title check. I ran every `bash` block in `docs/api-examples.md` against a live server to fix it.

**Decisions where the prompt was silent** (flagged rather than assumed):
- Only the organizer of an event may add tiers or publish it (`FORBIDDEN` otherwise). Without this, anyone could publish anyone's event until roles arrive in Build 7.
- Booking tickets for a draft event is `INVALID_STATE`.
- `GET /api/bookings/:reference` was added (owner only) because "booking retrieval" is a required service operation and is not otherwise reachable.
- The mock card is chosen with `paymentMethod` (`mock_success` default, `mock_declined`); any other body field, such as `cardNumber`, is rejected.
- Cancelling a paid booking is `INVALID_STATE` (not `INVALID_TRANSITION`, because the state machine does allow `paid -> cancelled`; it is the Build 4 policy that forbids it).
- Booking references are matched ignoring case and spaces, since they are read out loud.
- Unknown body fields and unknown query parameters are rejected with `VALIDATION`.

**Known limit (not fixed on purpose):** no locks or transactions, as instructed. The booking and payment code reads a row, checks it, then writes it back. That is only safe today because the in-memory repository answers immediately, so two requests never interleave. A test fires 20 simultaneous requests for one seat and passes, but it is labelled as a characterisation test, not a guarantee. With SQLite in Build 5 this becomes the real overselling problem, and the same applies to a double payment.

## Build 5

### Prompt 1: move to SQLite and reproduce the problem (docs/build-5.md)
- **What I asked:** `schema.sql` and `connection.js` with `node:sqlite`, a SQLite repository with the same methods as the memory one, a seed script, and a demo with 50 simultaneous bookings for one seat, with no fix yet.
- **What came back:** `src/db/schema.sql`, `src/db/connection.js`, `src/repositories/sqlite.js`, `scripts/seed.js`, `scripts/oversell-demo.js`, `DATABASE_PATH` in `src/config.js`, and the server now runs on a SQLite file.
- **What was wrong (or "nothing"):** (1) The Build 4 code did not show the overselling on its own: each HTTP request ran to completion before the next one started, so the race only appears when requests overlap (`Promise.all` straight into the service). A first plain run of the Build 4 code therefore proved nothing; the demo needs the overlap, and its "before" run uses a deliberately unsafe repository (`scripts/lib/naiveSeatRepository.js`: read, check, write back an absolute number) that behaves like the Build 4 service did. It sells the one ticket to 50 of 50 people while the counter says `sold = 1`. (2) The `CHECK (sold <= capacity)` constraint does NOT catch this bug: each of the 50 writers writes the number 1, which is allowed. A lost update is invisible to a CHECK. The CHECK is only a safety net for statements that add to the counter. (3) The users table has a foreign key from events and bookings, but there is no signup until Build 7, so the repository inserts a user row (`INSERT OR IGNORE`) the first time an `x-user-id` creates an event or a booking. (4) `tiers.update()` could silently overwrite `sold` with a stale number (the same lost update). It now never writes `sold`; seats change only inside the booking operations. (5) My memory repository kept `tierIds` on the event while SQLite derives them from the tiers table, so the two disagreed. A shared repository test caught it; both derive them now.

### Prompt 2: fix it
- **What I asked:** Fix the overselling in the database with one atomic statement, explain why a lock variable and checking twice do not work, add `test/oversell.test.js`, and show the demo before and after.
- **What came back:** `UPDATE ticket_tiers SET sold = sold + ? WHERE id = ? AND sold + ? <= capacity` inside a transaction together with the booking INSERT, and the number of changed rows tells us whether we won. `npm run oversell` prints before: 50 of 50 bought the one ticket; after: 1 of 50 (49 `SOLD_OUT`).
- **What was wrong (or "nothing"):** (1) Taking the seats and saving the booking must be ONE step. If they were two repository calls, a failure between them (for example a duplicate reference) would keep the seats and lose the booking. `createReservingSeats` does both in one transaction and rolls the seats back if the insert fails. (2) The same race exists for cancelling (two cancels would give the seats back twice and could free another person's seat) and for paying. Cancelling is now `cancelReleasingSeats` (only succeeds if the booking is still `pending`) and the pay step uses `transitionStatus(id, from, to)`, which changes the status only if it is still `from`. (3) To prove the test is meaningful I sabotaged the fix seven ways (drop the capacity condition from the SQL, from the memory repository, drop the `pending` condition, drop the status condition, remove the CHECK from the schema, stop taking seats in the service, switch off foreign keys). Six make tests fail. The foreign-keys one does not: `node:sqlite` turns foreign keys on by default, so the pragma is redundant (I kept it to be explicit).

**Why a lock variable and checking twice do not work (two sentences):** A lock variable (`if (!locked) { locked = true; ... }`) has the same problem it is trying to solve, because "look at the flag" and "set the flag" are two separate steps that another request can slip between, and it also does nothing once there is more than one server process. Checking twice only makes the gap smaller: after the second check and before the write another request can still run, so the only real fix is to make the check and the change one indivisible step inside the database.

**Known limit (not fixed, belongs to Build 8):** paying is not fully safe against two simultaneous payments for the same booking. Only one request can mark it `paid` (the other gets `INVALID_TRANSITION`), but both may already have called the payment gateway, so the card could be charged twice. Preventing that needs an idempotency key or a "payment in progress" state, and a refund to undo a duplicate charge. A test records the part that is guaranteed (one `paid`, one `INVALID_TRANSITION`).

## Build 6

### Prompt 1: the website on mock data (docs/build-6.md)
- **What I asked:** Pages for the event list and event detail on mock data, with filters, tier selection, a mock checkout and a hold countdown, no framework and no build step.
- **What came back:** `public/index.html`, `event.html`, `css/styles.css`, `js/{format,ui,mockData,mockApi,api,layout}.js`, `js/pages/{home,event}.js` and `test/frontend.test.js` (22 tests).
- **What was wrong (or "nothing"):** (1) Found only by running it in a real browser: the browser's own number-input validation stopped my "12.5" filter case, so the filters form got `novalidate` and the page does its own checks. (2) My first `field()` helper made element ids with `Math.random`; replaced by a counter (the brief says never use it for ids). (3) The browser script had two mistakes of its own (typing letters into a number input; reading text that was briefly null); fixed in the script, not the page. (4) One documented error message was wrong because the date is checked before the title; I ran every example to find it.

## Build 7

### Prompt 1: accounts, roles, real API (docs/build-7.md)
- **What I asked:** Signup and login with hashed passwords, signed tokens from `node:crypto`, three roles enforced on the server, private bookings, and the website talking to the real API.
- **What came back:** `src/lib/{password,token}.js`, `authService`, `guards`, `authRoutes`, services that take an actor `{id, role}`, a `users.password_hash` column with a migration for old database files, login/tickets/organizer pages, 50+ new tests.
- **What was wrong (or "nothing"):** (1) My 280 tests passed on the first run, which proves little, so I broke eight security rules on purpose (remove the owner check, the role check, the event-owner check, show drafts to everyone, accept `alg: none`, ignore expiry, open staff signup, ignore bookings when unpublishing). All eight were caught. (2) My first browser script waited for a URL pattern that also matched the `?next=` parameter of the login page, so it raced ahead; the page was fine. (3) The old Build 5 shim that inserts a placeholder user row the first time an id is seen is still there for repository-level tests; such a row has no password so it can never log in. It should be removed once those tests create real users.

**Decisions where the brief and the stories disagree (flagged, not silently assumed):**
- **Someone else's booking: 403 or 404?** The Build 7 prompt says `NOT_FOUND`, the S13 acceptance criterion says `FORBIDDEN`. I followed the acceptance criterion (`FORBIDDEN`) because that is the testable requirement and it was already the Build 4 behaviour. Answering 404 would hide that the reference exists; one line in `getOwnBooking` changes it if you prefer that.
- **Unpublish (S04):** its criteria were never written (see `docs/s04-proposed-criteria.md`). I implemented the proposed rule (an event with live bookings cannot be unpublished) and the tests say "proposed". Please approve or change.
- **Staff can sign up by themselves?** The brief lists roles but not who creates staff. Letting anyone pick `staff` would let them admit people at the door, so it is refused unless `ALLOW_STAFF_SIGNUP=true`; `npm run seed` creates a demo staff user.
- **The login token is kept in `sessionStorage`** (ends with the tab). A `HttpOnly` cookie is safer against script theft but needs CSRF protection. Written down in `docs/security-checklist.md`.

## Build 8

### Prompt 1: refunds, expiry, waitlist, clock (docs/build-8.md)
- **What I asked:** Refund policy by time before the event, unpaid bookings that expire, a first-come waitlist whose offers hold the seat and expire, a controllable clock, and tests for every boundary and race.
- **What came back:** `src/lib/clock.js`, `src/domain/refundPolicy.js`, gateway `refund()`, `seatService`, `waitlistService`, `src/jobs/maintenance.js`, new atomic repository operations on both repositories, 87 new tests, and a real-browser run with short timers.
- **What was wrong (or "nothing"):** (1) My test expected a 10,000 refund but the booking was 2 x 2,500 = 5,000: the code was right, my arithmetic was wrong. (2) Bookings listed "newest first" came out in the wrong order once the fake clock gave every booking the same millisecond; the sort now breaks ties by insertion order. (3) Tests that used the real clock would have started failing when the real date passed the sample event's date; the test harness now always injects a fixed clock. (4) A paid cancel previously answered `INVALID_STATE` (a Build 4 rule); that test was changed on purpose to the new behaviour, not deleted.

**Decisions:**
- Boundaries belong to the better tier: exactly 7 days is 100%, exactly 2 days is 50%; at or after the start time cancelling is `EVENT_STARTED`. Refunds round **down** to a whole cent.
- A paid booking with money returned ends `refunded`; with nothing due it ends `cancelled`. Either way the seats are released.
- One waitlist entry is one ticket (quantity is not supported, to keep "first in line" unambiguous). The head of the line blocks the people behind it.
- While anyone is waiting for a tier, ordinary bookings of it are refused so a stranger cannot take a freed seat before the person at the front.
- **The double-charge window from Build 5 is closed:** a payment that loses a race (the hold expired, or another payment won) is refunded at once. A test makes the hold expire while the card is being charged.
- **Not done:** the brief's "debugging exercise" for this build was not in the files I was given, so I did not invent one. Send it and I will do it.

**Known limit (not fixed):** if the gateway fails after a cancel has already been recorded, the booking is cancelled with `refundCents` but no `refundId` and the failure is logged; there is no retry job.

## Build 9

### Prompt 1: tickets, check-in, security, CI (docs/build-9.md)
- **What I asked:** Signed QR tickets, staff check-in that admits each ticket once, forged/cancelled/duplicate rejection, security headers, rate limiting, a security checklist and a GitHub Actions workflow.
- **What came back:** `ticketToken`, `checkinService`, `rateLimit`, `securityHeaders`, `public/js/qr.js`, `checkin.html`, `.github/workflows/ci.yml`, `.env.example`, `docs/security-checklist.md`, 50+ tests.
- **What was wrong (or "nothing"):** (1) **The brief expects a vendored QR library; none was in the files and the package registry and GitHub are blocked here, and I was told not to route around that.** I wrote my own small encoder. My first version used error-correction table entries from memory up to version 15; a real QR reader (OpenCV) decoded versions 1 to 12 and failed from 13 up, so those entries were removed and the encoder is capped at 12 (about 250 bytes; a ticket is about 90). The decode test runs when OpenCV is present and is shown as skipped, with the reason, when it is not. (2) My first check-in tests failed for test reasons: the fake clock moved past the login token's life, and three staff accounts signed up at once with the same helper. (3) 10 mutation checks (non-atomic check-in in both repositories, signature not checked, role not required, cancelled accepted, event not compared, code issued for unpaid, no headers, no rate limit, forwarded header always trusted) were all caught. (4) **The GitHub Actions file could not be run here.** I checked it only by reading it; it needs a first push to GitHub to be proven.

**Decisions:** a separate secret signs tickets (the app refuses to start if both are equal); a scan that loses a race reports `DUPLICATE_SCAN` with the first scan time; any staff member can scan at any event (no assignment); `X-Forwarded-For` is ignored unless `TRUST_PROXY=true`; no HSTS because this server does not do HTTPS.

**What I verified in a browser (headless Chromium, scripts not kept in the repo):** login redirects, role-based menus, hostile event title shown as text, refund preview before confirming, waitlist join/offer/expiry with short timers, the QR on screen decoded by OpenCV to the signed code, staff rejecting forged / wrong-event / duplicate and admitting once, and no Content-Security-Policy violations on any page.
