# API examples (Builds 4 to 9)

Every call below works with `curl`. Run the blocks top to bottom in one terminal: later steps reuse ids and tokens saved by earlier ones.

Start the server in another terminal:

```sh
npm run seed         # three sample events and three demo logins (data/ticketing.db)
npm start            # listens on http://localhost:3000 (set PORT to change it)
```

Data is kept in the SQLite file `data/ticketing.db` (set `DATABASE_PATH` to change it), so it is still there after a restart. For an empty start, delete that file. `npm run seed` also creates the demo logins used below (password `demo-password-1`): `organizer@example.com`, `ada@example.com` and `staff@example.com`.

Notes that apply to every call:

- Money is **whole cents** (`500000` = 5,000.00).
- You say who you are with a login token: `Authorization: Bearer <token>` (Build 7). Get one from `POST /api/auth/login` or `/api/auth/signup`. The old `x-user-id` header no longer works. Tokens last 8 hours.
- There are three roles. Organizers create and publish events, attendees book and pay, **staff** check people in. The server checks the role on every call.
- Send JSON bodies with `content-type: application/json`.
- Ids, references, tokens and timestamps in the responses below change on every run.
- Every error has the same shape: `{"error":{"code":"...","message":"..."}}` (a few add `details`). The table at the end lists the codes and HTTP statuses.
- Login, signup and check-in are rate limited per IP (`429 RATE_LIMITED` with a `Retry-After` header).

## 0. Set up and log in

The ids you need are read out of each response with Node, which you already have, so nothing else needs installing.

```bash
BASE=${BASE:-http://localhost:3000}
field() { node -pe "JSON.parse(require('fs').readFileSync(0)).$1"; }   # field event.id  <  response
login() { curl -s -X POST $BASE/api/auth/login -H 'content-type: application/json' \
  -d "{\"email\":\"$1\",\"password\":\"demo-password-1\"}" | field token; }
curl -s $BASE/health
ORG=$(login organizer@example.com)
ADA=$(login ada@example.com)
STAFF=$(login staff@example.com)
```

```json
{"status":"ok"}
```

Create your own account (an attendee here; `role` may be `attendee` or `organizer`, and `staff` only if the operator set `ALLOW_STAFF_SIGNUP=true`):

```bash
BAYO_EMAIL="bayo$(date +%s)@example.com"
SIGNUP=$(curl -s -X POST $BASE/api/auth/signup -H 'content-type: application/json' \
  -d "{\"email\":\"$BAYO_EMAIL\",\"password\":\"correct-horse-1\",\"name\":\"Bayo\"}")
echo "$SIGNUP"
BAYO=$(echo "$SIGNUP" | field token)
```

```json
{"user":{"id":"...","email":"bayo1795900000@example.com","name":"Bayo","role":"attendee"},"token":"eyJ..."}
```

The password is never stored or returned (only a salted scrypt hash is kept). A wrong password and an unknown email give the **same** answer, so the form cannot be used to find out who has an account:

```bash
curl -s -X POST $BASE/api/auth/login -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"wrong-password-1"}'
```

```json
{"error":{"code":"INVALID_CREDENTIALS","message":"Wrong email or password"}}
```

Who am I, and what if I send nothing or a bad token (`401 UNAUTHENTICATED`, always the same message):

```bash
curl -s $BASE/api/auth/me -H "authorization: Bearer $ADA"
curl -s $BASE/api/auth/me -H "authorization: Bearer not.a.token"
```

## 1. Create an event

`POST /api/events` → `201`. **Organizers only.** The event starts as a **draft** and is not on the public list. Required: `title`, `city`, `startsAt` (a real date). Optional: `venue`. The logged-in organizer becomes its owner; you cannot choose another.

```bash
STARTS=$(node -pe "new Date(Date.now() + 10 * 864e5).toISOString()")   # 10 days from now
EVENT=$(curl -s -X POST $BASE/api/events \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $ORG" \
  -d "{\"title\":\"Lagos Tech Meetup\",\"city\":\"Lagos\",\"venue\":\"Yaba Hub\",\"startsAt\":\"$STARTS\"}")
echo "$EVENT"
EVENT_ID=$(echo "$EVENT" | field event.id)
```

```json
{"event":{"id":"0ba5b8dd-...","organizerId":"...","title":"Lagos Tech Meetup","city":"Lagos","venue":"Yaba Hub","startsAt":"2026-12-10T10:00:00.000Z","status":"draft","tierIds":[]}}
```

A missing title or city, or a date that is not a real date, gives `400 VALIDATION` and nothing is saved. An attendee gets `403 FORBIDDEN`:

```bash
curl -s -X POST $BASE/api/events -H 'content-type: application/json' -H "authorization: Bearer $ORG" \
  -d '{"title":"","city":"Lagos","startsAt":"not-a-date"}'
curl -s -X POST $BASE/api/events -H 'content-type: application/json' -H "authorization: Bearer $ADA" \
  -d "{\"title\":\"Nope\",\"city\":\"Lagos\",\"startsAt\":\"$STARTS\"}"
```

```json
{"error":{"code":"VALIDATION","message":"startsAt must be a valid date"}}
{"error":{"code":"FORBIDDEN","message":"This needs the organizer role"}}
```

## 2. Add ticket tiers

`POST /api/events/:id/tiers` → `201`. Only the event's organizer. `priceCents` is a whole number (0 or more), `capacity` is a whole number of at least 1.

```bash
TIER=$(curl -s -X POST $BASE/api/events/$EVENT_ID/tiers \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $ORG" \
  -d '{"name":"General","priceCents":500000,"capacity":5}')
echo "$TIER"
TIER_ID=$(echo "$TIER" | field tier.id)
SOLO=$(curl -s -X POST $BASE/api/events/$EVENT_ID/tiers -H 'content-type: application/json' -H "authorization: Bearer $ORG" \
  -d '{"name":"VIP (one seat)","priceCents":1000000,"capacity":1}')
SOLO_ID=$(echo "$SOLO" | field tier.id)
```

```json
{"tier":{"id":"d755f9c9-...","eventId":"0ba5b8dd-...","name":"General","priceCents":500000,"capacity":5,"sold":0,"seatsLeft":5}}
```

A price such as `19.99`, a capacity of `0`, or a missing name gives `400 VALIDATION`. An unknown event id gives `404 NOT_FOUND`; an organizer who does not own the event gets `403 FORBIDDEN`.

## 3. Publish the event

`POST /api/events/:id/publish` → `200`. No body. An event with no tiers cannot be published (`409 INVALID_STATE`).

```bash
curl -s -X POST $BASE/api/events/$EVENT_ID/publish -H "authorization: Bearer $ORG"
```

```json
{"event":{"id":"0ba5b8dd-...","title":"Lagos Tech Meetup","status":"published","tierIds":["d755f9c9-...","..."]}}
```

## 4. Search, list and read events

`GET /api/events` → `200`. Public (no token needed); **only published events** are listed.

| Query parameter | Meaning |
|---|---|
| `q` | text in the title or venue, any case |
| `city` | the whole city name, any case |
| `from`, `to` | inclusive dates (`2026-12-05` or a full ISO time); a date-only `to` covers the whole day |
| `maxPriceCents` | whole cents; compared with each event's cheapest tier; events with no tier are left out |
| `onlyAvailable` | `true` keeps only events with seats left |
| `sortBy` | `date` (default, earliest first), `price` (cheapest first) or `availability` (most seats first). Ties: title, then id |

```bash
curl -s $BASE/api/events
curl -s "$BASE/api/events?q=tech&city=lagos&maxPriceCents=600000&onlyAvailable=true&sortBy=price"
```

```json
{"events":[{"id":"0ba5b8dd-...","title":"Lagos Tech Meetup","city":"Lagos","venue":"Yaba Hub","startsAt":"...","status":"published","tierCount":2,"minPriceCents":500000,"seatsLeft":6,"tiers":[{"id":"d755f9c9-...","name":"General","priceCents":500000,"capacity":5,"seatsLeft":5}]}]}
```

A bad date, a price that is not a whole number, an unknown `sortBy`, a repeated or unknown parameter all give `400 VALIDATION`:

```bash
curl -s "$BASE/api/events?maxPriceCents=12.5"
```

```json
{"error":{"code":"VALIDATION","message":"maxPriceCents must be a whole number of cents"}}
```

One event, with its tiers (`GET /api/events/:id`; a draft is only visible to its own organizer, everyone else gets `404`), and the organizer's own events including drafts (`GET /api/my/events`, organizers only):

```bash
curl -s $BASE/api/events/$EVENT_ID
curl -s $BASE/api/my/events -H "authorization: Bearer $ORG"
```

## 5. Book tickets

`POST /api/bookings` → `201`. Between 1 and 10 tickets from one tier of a **published** event. The booking starts as `pending` and holds the seats until `expiresAt` (10 minutes by default). After that the seats are released (section 8).

```bash
BOOKING=$(curl -s -X POST $BASE/api/bookings \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $ADA" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":2}")
echo "$BOOKING"
REFERENCE=$(echo "$BOOKING" | field booking.reference)
```

```json
{"booking":{"id":"14c379dc-...","reference":"UMGLUK93","userId":"...","tierId":"d755f9c9-...","quantity":2,"amountCents":1000000,"status":"pending","createdAt":"...","expiresAt":"...","tierName":"General","event":{"id":"0ba5b8dd-...","title":"Lagos Tech Meetup","city":"Lagos","venue":"Yaba Hub","startsAt":"..."}}}
```

Only 3 seats are left now, so asking for 4 is refused and nothing changes:

```bash
curl -s -X POST $BASE/api/bookings -H 'content-type: application/json' -H "authorization: Bearer $BAYO" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":4}"
```

```json
{"error":{"code":"SOLD_OUT","message":"Only 3 ticket(s) left in General"}}
```

A quantity of 0, a negative or fractional number, text, or more than 10 gives `400 VALIDATION`.

Bookings are **private**. You can read yours back (the reference may be typed in any case), list all of yours (`GET /api/bookings`, newest first), and anyone else asking for it gets `403 FORBIDDEN`:

```bash
curl -s $BASE/api/bookings/$REFERENCE -H "authorization: Bearer $ADA"
curl -s $BASE/api/bookings -H "authorization: Bearer $ADA"
curl -s $BASE/api/bookings/$REFERENCE -H "authorization: Bearer $BAYO"
```

```json
{"error":{"code":"FORBIDDEN","message":"This booking belongs to someone else"}}
```

## 6. Pay for a booking

`POST /api/bookings/:reference/pay` → `200`. Only the person who made the booking can pay. No real card is ever sent: choose the outcome with `paymentMethod` (`mock_success`, the default, or `mock_declined`). Sending a card number or any other field is rejected with `400 VALIDATION`.

A declined payment: `402 PAYMENT_DECLINED`, and the booking stays `pending` so you can try again.

```bash
curl -s -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H 'content-type: application/json' -H "authorization: Bearer $ADA" \
  -d '{"paymentMethod":"mock_declined"}'
```

```json
{"error":{"code":"PAYMENT_DECLINED","message":"The payment was declined. The booking is still pending; you can try again."}}
```

A successful payment. The booking now has a `ticketCode`: the text inside the ticket's QR code (see section 10).

```bash
PAID=$(curl -s -X POST $BASE/api/bookings/$REFERENCE/pay \
  -H 'content-type: application/json' -H "authorization: Bearer $ADA" \
  -d '{"paymentMethod":"mock_success"}')
echo "$PAID"
TICKET=$(echo "$PAID" | field booking.ticketCode)
```

```json
{"booking":{"id":"14c379dc-...","reference":"UMGLUK93","quantity":2,"amountCents":1000000,"status":"paid","paymentId":"pay_...","paidAt":"...","ticketCode":"v1.eyJyIjoiVU1HTFVLOTMiLCJpYXQiOjE3OTU5MDAwMDB9.p3...","tierName":"General","event":{"id":"0ba5b8dd-...","title":"Lagos Tech Meetup"}}}
```

Paying again for an already paid or cancelled booking is `409 INVALID_TRANSITION`, and the card is not charged a second time. Paying after the hold ran out is `410 BOOKING_EXPIRED` (nothing is charged).

## 7. Cancel and get a refund

`GET /api/bookings/:reference/refund` shows what a cancel would give back **without changing anything**, so a page can ask "are you sure?". `POST /api/bookings/:reference/cancel` then cancels. Only the owner.

Refund policy (by time until the event starts): **7 days or more: 100%**, **2 days or more: 50%**, **less: 0%** (the exact boundary belongs to the better tier). Amounts are rounded **down** to a whole cent. Once the event has started: `409 EVENT_STARTED`. An unpaid booking can always be cancelled for nothing. Either way the seats are released exactly once.

```bash
B2=$(curl -s -X POST $BASE/api/bookings -H 'content-type: application/json' -H "authorization: Bearer $BAYO" \
  -d "{\"tierId\":\"$TIER_ID\",\"quantity\":1}")
REFERENCE2=$(echo "$B2" | field booking.reference)
curl -s -X POST $BASE/api/bookings/$REFERENCE2/pay -H "authorization: Bearer $BAYO" > /dev/null
curl -s $BASE/api/bookings/$REFERENCE2/refund -H "authorization: Bearer $BAYO"
curl -s -X POST $BASE/api/bookings/$REFERENCE2/cancel -H "authorization: Bearer $BAYO"
```

```json
{"refund":{"refundCents":500000,"percent":100,"amountCents":500000}}
{"booking":{"id":"65460bfc-...","reference":"LD4D87YE","quantity":1,"amountCents":500000,"status":"refunded","refundCents":500000,"refundId":"ref_...","paymentId":"pay_...","cancelReason":"customer", "...":"..."}}
```

A booking with no refund due (less than 2 days to go) ends as `cancelled` instead of `refunded`. Cancelling the same booking again is `409 INVALID_TRANSITION` and the seats are not released a second time:

```bash
curl -s -X POST $BASE/api/bookings/$REFERENCE2/cancel -H "authorization: Bearer $BAYO"
```

```json
{"error":{"code":"INVALID_TRANSITION","message":"Cannot transition booking from refunded to cancelled"}}
```

## 8. Unpaid bookings expire

Nothing to call: a job (every 30 seconds, `MAINTENANCE_INTERVAL_SECONDS`) cancels pending bookings older than the hold time (`HOLD_SECONDS`, default 600) and releases their seats. The booking shows `status: "cancelled"` with `cancelReason: "expired"`. A paid booking is never touched. To try it quickly start the server with `HOLD_SECONDS=20 MAINTENANCE_INTERVAL_SECONDS=2 npm start`.

## 9. The waitlist

`POST /api/waitlist` → `201`, body `{"tierId": "..."}`. Only for a **sold-out** tier (`409 NOT_SOLD_OUT` otherwise); joining twice is `409 ALREADY_ON_WAITLIST`. People are served strictly in order. When a seat is freed, it is **held** for the first person in line for `OFFER_SECONDS` (default 900): nobody else can buy it. If they do not accept in time it passes to the next person; accepting late is `410 OFFER_EXPIRED`.

```bash
# Ada buys the only VIP seat, Bayo joins the line
VIP=$(curl -s -X POST $BASE/api/bookings -H 'content-type: application/json' -H "authorization: Bearer $ADA" -d "{\"tierId\":\"$SOLO_ID\",\"quantity\":1}")
VIP_REF=$(echo "$VIP" | field booking.reference)
curl -s -X POST $BASE/api/bookings/$VIP_REF/pay -H "authorization: Bearer $ADA" > /dev/null
curl -s -X POST $BASE/api/waitlist -H 'content-type: application/json' -H "authorization: Bearer $BAYO" -d "{\"tierId\":\"$SOLO_ID\"}"
curl -s -X POST $BASE/api/waitlist -H 'content-type: application/json' -H "authorization: Bearer $BAYO" -d "{\"tierId\":\"$SOLO_ID\"}"
curl -s -X POST $BASE/api/waitlist -H 'content-type: application/json' -H "authorization: Bearer $BAYO" -d "{\"tierId\":\"$TIER_ID\"}"
```

```json
{"entry":{"id":"...","tierId":"...","userId":"...","status":"waiting","createdAt":"...","tierName":"VIP (one seat)","event":{"id":"...","title":"Lagos Tech Meetup","city":"Lagos","startsAt":"..."},"position":1}}
{"error":{"code":"ALREADY_ON_WAITLIST","message":"You are already on the waitlist for this tier"}}
{"error":{"code":"NOT_SOLD_OUT","message":"This tier still has seats, so you can book it directly"}}
```

Ada cancels (her refund is 100%). The freed seat is now **held for Bayo**. `GET /api/waitlist` shows his place or offer (`offerExpiresAt` is the deadline); `POST /api/waitlist/:id/accept` turns the offer into a normal pending booking at the tier price, which he then pays. `POST /api/waitlist/:id/leave` gives an offer up (the seat passes on).

```bash
curl -s -X POST $BASE/api/bookings/$VIP_REF/cancel -H "authorization: Bearer $ADA" > /dev/null
OFFERS=$(curl -s $BASE/api/waitlist -H "authorization: Bearer $BAYO")
echo "$OFFERS"
ENTRY_ID=$(echo "$OFFERS" | field entries[0].id)
ACCEPTED=$(curl -s -X POST $BASE/api/waitlist/$ENTRY_ID/accept -H "authorization: Bearer $BAYO")
echo "$ACCEPTED"
VIP_REF2=$(echo "$ACCEPTED" | field booking.reference)
curl -s -X POST $BASE/api/bookings/$VIP_REF2/pay -H "authorization: Bearer $BAYO" | field booking.status
```

```json
{"entries":[{"id":"...","status":"offered","offeredAt":"...","offerExpiresAt":"...","tierName":"VIP (one seat)", "...":"..."}]}
{"booking":{"reference":"...","quantity":1,"amountCents":1000000,"status":"pending","expiresAt":"...", "...":"..."}}
paid
```

## 10. Check in at the door (staff)

The `ticketCode` from section 6 is what the QR code on `tickets.html` contains. It is signed with a secret only the server knows (HMAC-SHA256) and holds just the booking reference and the time it was issued: no name, no email. `POST /api/checkin` is for **staff only**; send the code and, optionally, the `eventId` of the event at this door.

```bash
curl -s -X POST $BASE/api/checkin -H 'content-type: application/json' -H "authorization: Bearer $STAFF" \
  -d "{\"code\":\"$TICKET\",\"eventId\":\"$EVENT_ID\"}"
```

```json
{"admitted":true,"ticket":{"reference":"UMGLUK93","status":"checked_in","quantity":2,"tierName":"General","event":{"id":"0ba5b8dd-...","title":"Lagos Tech Meetup"},"checkedInAt":"..."}}
```

Everything that must be refused is refused, and nobody is admitted:

```bash
# scanned a second time: shows when it was first used
curl -s -X POST $BASE/api/checkin -H 'content-type: application/json' -H "authorization: Bearer $STAFF" -d "{\"code\":\"$TICKET\"}"
# an attendee trying to scan
curl -s -X POST $BASE/api/checkin -H 'content-type: application/json' -H "authorization: Bearer $ADA" -d "{\"code\":\"$TICKET\"}"
# an edited or made-up code
curl -s -X POST $BASE/api/checkin -H 'content-type: application/json' -H "authorization: Bearer $STAFF" -d '{"code":"v1.eyJyIjoiQUFBQUFBQUEiLCJpYXQiOjF9.not-a-real-signature"}'
```

```json
{"error":{"code":"DUPLICATE_SCAN","message":"Already used at 2026-11-24T10:15:00.000Z","details":{"checkedInAt":"2026-11-24T10:15:00.000Z"}}}
{"error":{"code":"FORBIDDEN","message":"This needs the staff role"}}
{"error":{"code":"INVALID_TICKET","message":"This ticket code is not valid"}}
```

A ticket for a different event is `409 WRONG_EVENT`, a cancelled or refunded booking's code is `409 TICKET_CANCELLED` (even though its signature is genuine), and an unpaid booking is `409 TICKET_NOT_PAID`. If two staff scan the same code at the same moment, exactly one is admitted.

## 11. Unpublish

`POST /api/events/:id/unpublish` → `200`. Organizer who owns it. **Proposed rule** (the criteria for S04 were never supplied, see `docs/s04-proposed-criteria.md`): an event that has live bookings cannot be unpublished, because those people would be stranded.

```bash
curl -s -X POST $BASE/api/events/$EVENT_ID/unpublish -H "authorization: Bearer $ORG"
```

```json
{"error":{"code":"INVALID_STATE","message":"This event has bookings, so it cannot be unpublished"}}
```

## Error codes

| Code | HTTP status | When |
|---|---|---|
| `VALIDATION` | 400 | missing or malformed input, unknown fields or query parameters |
| `INVALID_JSON` | 400 | the body is not valid JSON |
| `INVALID_PATH` | 400 | the URL contains a bad escape |
| `INVALID_TICKET` | 400 | the ticket code was edited, made up, or is not ours |
| `UNAUTHENTICATED` | 401 | no token, or a bad, expired or forged one |
| `INVALID_CREDENTIALS` | 401 | wrong email or password |
| `PAYMENT_DECLINED` | 402 | the mock card was declined; the booking stays pending |
| `FORBIDDEN` | 403 | wrong role, or the booking/event/entry belongs to someone else |
| `NOT_FOUND` | 404 | unknown event, tier, booking, or API route |
| `EMAIL_TAKEN` | 409 | that email is already registered |
| `SOLD_OUT` | 409 | not enough seats left (also while a waitlist has the freed seats) |
| `NOT_SOLD_OUT` | 409 | joining the waitlist of a tier that still has seats |
| `ALREADY_ON_WAITLIST` | 409 | joining a tier's waitlist twice |
| `EVENT_STARTED` | 409 | cancelling after the event has started |
| `INVALID_STATE` | 409 | e.g. publishing without tiers, booking a draft event, unpublishing an event with bookings |
| `INVALID_TRANSITION` | 409 | the booking life cycle does not allow it (paying a cancelled or paid booking, cancelling twice) |
| `WRONG_EVENT` | 409 | the ticket is for a different event |
| `DUPLICATE_SCAN` | 409 | the ticket was already used (`details.checkedInAt` says when) |
| `TICKET_CANCELLED` | 409 | the booking was cancelled or refunded |
| `TICKET_NOT_PAID` | 409 | the booking is still unpaid |
| `BOOKING_EXPIRED` | 410 | paying after the seat hold ran out |
| `OFFER_EXPIRED` | 410 | accepting a waitlist offer after its deadline |
| `PAYLOAD_TOO_LARGE` | 413 | the body is over 1,000,000 bytes |
| `RATE_LIMITED` | 429 | too many attempts from one IP; see `Retry-After` |
| `INTERNAL_ERROR` | 500 | something unexpected; the response never contains a stack trace |
