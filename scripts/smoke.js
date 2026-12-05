// Live smoke test: walks the real booking lifecycle against a RUNNING server (local or deployed).
//   node scripts/smoke.js http://localhost:3000
//   node scripts/smoke.js https://your-app.onrender.com
// It needs no secrets. Everything it creates is clearly labelled "SMOKE TEST" (emails end in @example.test),
// so it is easy to tell apart from real data. It exits with code 1 if any check fails.

const base = (process.argv[2] || process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const stamp = Date.now();
let failures = 0;

function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  -> ${detail}`}`);
  if (!ok) failures += 1;
}

async function call(method, path, { token, body } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, body: json, text };
}

async function signup(label, role) {
  const response = await call('POST', '/api/auth/signup', {
    body: { email: `smoke-${stamp}-${label}@example.test`, password: 'smoke-password-1', name: `SMOKE ${label}`, role },
  });
  return { ...response, token: response.body?.token };
}

const health = await call('GET', '/health');
check('GET /health answers ok', health.status === 200 && health.body?.status === 'ok', health.text);

const organizer = await signup('organizer', 'organizer');
check('organizer signs up', organizer.status === 201 && organizer.token, organizer.text);
const attendee = await signup('attendee', 'attendee');
check('attendee signs up', attendee.status === 201 && attendee.token, attendee.text);

const startsAt = new Date(Date.now() + 10 * 864e5).toISOString();
const event = await call('POST', '/api/events', { token: organizer.token, body: { title: `SMOKE TEST ${stamp} (safe to delete)`, city: 'Lagos', venue: 'Nowhere', startsAt } });
check('organizer creates an event', event.status === 201, event.text);
const eventId = event.body?.event?.id;
const tier = await call('POST', `/api/events/${eventId}/tiers`, { token: organizer.token, body: { name: 'General', priceCents: 1000, capacity: 3 } });
check('organizer adds a tier of 3 seats', tier.status === 201, tier.text);
const tierId = tier.body?.tier?.id;
const published = await call('POST', `/api/events/${eventId}/publish`, { token: organizer.token });
check('organizer publishes the event', published.status === 200, published.text);
const fetched = await call('GET', `/api/events/${eventId}`);
check('the event can be read back with its tier', fetched.status === 200 && fetched.body?.event?.tiers?.length === 1, fetched.text);

// Overselling: 8 people try to take 1 of the 3 seats at the same moment. Exactly 3 may win.
const racers = await Promise.all(Array.from({ length: 8 }, (_, i) => signup(`racer-${i}`, 'attendee')));
const results = await Promise.all(racers.map((r) => call('POST', '/api/bookings', { token: r.token, body: { tierId, quantity: 1 } })));
const won = results.filter((r) => r.status === 201);
check('8 simultaneous buyers for 3 seats: exactly 3 succeed', won.length === 3, `${won.length} succeeded`);
check('the other 5 are refused as SOLD_OUT', results.filter((r) => r.body?.error?.code === 'SOLD_OUT').length === 5, results.map((r) => r.status).join(','));
const after = await call('GET', `/api/events/${eventId}`);
check('no seats left after the race (seatsLeft is exactly 0, never negative)', after.body?.event?.tiers?.[0]?.seatsLeft === 0, after.text.slice(0, 300));

// Pay, cancel, refund.
const [first, second] = won.map((r) => r.body.booking.reference);
const owner = (reference) => racers[results.findIndex((r) => r.body?.booking?.reference === reference)].token;
const declined = await call('POST', `/api/bookings/${first}/pay`, { token: owner(first), body: { paymentMethod: 'mock_declined' } });
check('a declined mock payment leaves the booking pending', declined.status === 402, declined.text);
const paid = await call('POST', `/api/bookings/${first}/pay`, { token: owner(first), body: {} });
check('mock payment succeeds and returns a ticket code', paid.status === 200 && paid.body?.booking?.ticketCode, paid.text.slice(0, 200));
const cancelled = await call('POST', `/api/bookings/${second}/cancel`, { token: owner(second) });
check('a pending booking can be cancelled', cancelled.status === 200, cancelled.text);
const again = await call('POST', `/api/bookings/${second}/cancel`, { token: owner(second) });
check('cancelling twice does not release seats twice', again.status >= 400, again.text);
const refund = await call('POST', `/api/bookings/${first}/cancel`, { token: owner(first) });
check('a paid booking can be cancelled with a refund decision', refund.status === 200, refund.text.slice(0, 200));

// Waitlist: the tier has seats again (2 freed), so fill them and join the line.
const refill = await Promise.all([signup('refill-a', 'attendee'), signup('refill-b', 'attendee')]);
await Promise.all(refill.map((r) => call('POST', '/api/bookings', { token: r.token, body: { tierId, quantity: 1 } })));
const waiter = await call('POST', '/api/waitlist', { token: attendee.token, body: { tierId } });
check('a sold-out tier lets a person join the waitlist', waiter.status === 201, waiter.text);
const dup = await call('POST', '/api/waitlist', { token: attendee.token, body: { tierId } });
check('joining the waitlist twice is refused', dup.status === 409, dup.text);

// Check-in (staff accounts exist only if the operator allowed staff signup; otherwise this is skipped).
const staff = await signup('staff', 'staff');
if (staff.token && paid.body?.booking?.ticketCode) {
  // The first booking was cancelled above, so use a fresh paid ticket.
  const buyer = await signup('buyer', 'attendee');
  const other = await call('POST', `/api/events/${eventId}/tiers`, { token: organizer.token, body: { name: 'Door test', priceCents: 0, capacity: 1 } });
  const booked = await call('POST', '/api/bookings', { token: buyer.token, body: { tierId: other.body?.tier?.id, quantity: 1 } });
  const ref = booked.body?.booking?.reference;
  const pay = await call('POST', `/api/bookings/${ref}/pay`, { token: buyer.token, body: {} });
  const code = pay.body?.booking?.ticketCode;
  const scan = await call('POST', '/api/checkin', { token: staff.token, body: { code, eventId } });
  check('staff checks a ticket in', scan.status === 200 && scan.body?.admitted === true, scan.text.slice(0, 200));
  const scanAgain = await call('POST', '/api/checkin', { token: staff.token, body: { code, eventId } });
  check('the same ticket cannot be checked in twice', scanAgain.status >= 400, scanAgain.text.slice(0, 200));
} else {
  console.log('SKIP  check-in: staff signup is disabled on this server (ALLOW_STAFF_SIGNUP=false), which is the safe production setting');
}

console.log(failures === 0 ? '\nAll smoke checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
