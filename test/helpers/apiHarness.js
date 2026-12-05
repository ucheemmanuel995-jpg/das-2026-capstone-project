// Starts the REAL application (real node:http server, real routes, services and the in-memory
// repository) on a free port and gives tests a tiny fetch wrapper.
import { createApplication } from '../../src/compose.js';
import { createFakeClock } from '../../src/lib/clock.js';
import * as mockPaymentGateway from '../../src/lib/mockPaymentGateway.js';
import { backends } from './repositoryFactories.js';

// makeBackend() -> { repository, close() }; the default is the in-memory repository.
export const TEST_SECRET = 'test-secret-test-secret-test-secret-0123';
export const TEST_TICKET_SECRET = 'ticket-secret-ticket-secret-ticket-0456';
// Cheap scrypt so the suite stays fast; the real default cost is tested in password.test.js.
const FAST_PASSWORD_COST = 2 ** 10;
const ORGANIZER_NAME = /^(org|o$|intruder)/;
const STAFF_NAME = /^staff/;

export async function startTestApp({ paymentGateway = mockPaymentGateway, makeBackend = backends[0][1], auth = {}, clock = createFakeClock('2026-11-20T12:00:00.000Z'), ...options } = {}) {
  const backend = await makeBackend();
  const app = createApplication({
    repository: backend.repository,
    paymentGateway,
    clock,
    ticketSecret: TEST_TICKET_SECRET,
    ...options,
    auth: { secret: TEST_SECRET, passwordCost: FAST_PASSWORD_COST, allowStaffSignup: true, ...auth },
  });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve); // port 0 = let the OS pick a free one
  });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;

  // Test people are real accounts: the first time a name is used it signs up (names like org-1 become
  // organizers, everyone else an attendee, or pass { role }) and the token is kept for later calls.
  const accounts = new Map();
  async function login(name, role = STAFF_NAME.test(name) ? 'staff' : ORGANIZER_NAME.test(name) ? 'organizer' : 'attendee') {
    if (!accounts.has(name)) {
      const email = `${name.replace(/[^a-z0-9]/gi, '-')}@example.com`;
      const { token, user } = await app.authService.signup({ email, password: 'correct-horse-1', role, name });
      accounts.set(name, { token, user });
    }
    return accounts.get(name);
  }

  // api('POST', '/api/events', { user: 'org-1', body: {...} }) -> { status, body, text, headers }
  // `user` logs in as that test person; `token` sends exactly that Bearer token (for token tests).
  async function api(method, path, { user, token, role, body, rawBody, headers = {} } = {}) {
    const requestHeaders = { ...headers };
    if (user !== undefined) requestHeaders.authorization = `Bearer ${(await login(user, role)).token}`;
    if (token !== undefined) requestHeaders.authorization = `Bearer ${token}`;
    let payload = rawBody;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      requestHeaders['content-type'] ??= 'application/json';
    }
    let response;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        response = await fetch(`${baseUrl}${path}`, { method, headers: requestHeaders, body: payload });
        break;
      } catch (error) {
        const code = error?.cause?.code ?? error?.code;
        if (code !== 'ECONNRESET' || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: response.status, body: json, text, headers: response.headers };
  }

  async function close() {
    await new Promise((resolve, reject) => app.server.close((error) => (error ? reject(error) : resolve())));
    await backend.close();
  }

  // Set-up most tests need: an organizer creates an event, adds tiers and publishes it.
  async function createPublishedEvent({
    organizer = 'org-1',
    title = 'Lagos Tech Meetup',
    city = 'Lagos',
    venue = 'Yaba Hub',
    startsAt = '2026-12-05T17:00:00Z',
    tiers = [{ name: 'General', priceCents: 5000, capacity: 3 }],
  } = {}) {
    const created = await api('POST', '/api/events', { user: organizer, body: { title, city, venue, startsAt } });
    const event = created.body.event;
    const addedTiers = [];
    for (const tier of tiers) {
      const added = await api('POST', `/api/events/${event.id}/tiers`, { user: organizer, body: tier });
      addedTiers.push(added.body.tier);
    }
    await api('POST', `/api/events/${event.id}/publish`, { user: organizer });
    return { event, tiers: addedTiers };
  }

  return { ...app, clock, backend, baseUrl, api, login, close, createPublishedEvent };
}
