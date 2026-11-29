// The ONLY file the pages use to get data. Pages never call fetch() themselves.
// Build 7: real fetch() calls to the server. The shapes match what mockApi.js returned in Build 6.

import { ApiError } from './apiError.js';
import { clearSession, getSession, saveSession } from './session.js';

export { ApiError };

async function request(method, path, { body, query } = {}) {
  const headers = {};
  const session = getSession();
  if (session) headers.authorization = `Bearer ${session.token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  let url = path;
  if (query) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') search.set(key, String(value));
    if ([...search].length > 0) url += `?${search}`;
  }

  let response;
  try {
    response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the server. Check your connection and try again.', 0);
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    /* not JSON */
  }
  if (!response.ok) {
    const error = payload?.error ?? {};
    // A rejected token means the session is over: forget it so the page can ask for a login.
    if (response.status === 401 && session && error.code === 'UNAUTHENTICATED') clearSession();
    const failure = new ApiError(error.code ?? 'ERROR', error.message ?? 'Something went wrong', response.status);
    failure.details = error.details ?? {};
    throw failure;
  }
  return payload;
}

// --- accounts
export async function signup(input) {
  const result = await request('POST', '/api/auth/signup', { body: input });
  saveSession(result);
  return result;
}
export async function login(input) {
  const result = await request('POST', '/api/auth/login', { body: input });
  saveSession(result);
  return result;
}
export const logout = () => clearSession();

// --- events (everyone)
export const listEvents = (params) => request('GET', '/api/events', { query: params });
export const getEvent = (id) => request('GET', `/api/events/${encodeURIComponent(id)}`);

// --- bookings (logged in)
export const createBooking = (input) => request('POST', '/api/bookings', { body: input });
export const listMyBookings = () => request('GET', '/api/bookings');
export const pay = (reference, input) => request('POST', `/api/bookings/${encodeURIComponent(reference)}/pay`, { body: input });
export const cancelBooking = (reference) => request('POST', `/api/bookings/${encodeURIComponent(reference)}/cancel`);

// --- refunds and the waitlist (Build 8)
export const previewRefund = (reference) => request('GET', `/api/bookings/${encodeURIComponent(reference)}/refund`);
export const joinWaitlist = (tierId) => request('POST', '/api/waitlist', { body: { tierId } });
export const listMyWaitlist = () => request('GET', '/api/waitlist');
export const acceptOffer = (id) => request('POST', `/api/waitlist/${encodeURIComponent(id)}/accept`);
export const leaveWaitlist = (id) => request('POST', `/api/waitlist/${encodeURIComponent(id)}/leave`);

// --- staff check-in (Build 9)
export const checkIn = (input) => request('POST', '/api/checkin', { body: input });

// --- organizer
export const listMyEvents = () => request('GET', '/api/my/events');
export const createEvent = (input) => request('POST', '/api/events', { body: input });
export const addTier = (eventId, input) => request('POST', `/api/events/${encodeURIComponent(eventId)}/tiers`, { body: input });
export const publishEvent = (eventId) => request('POST', `/api/events/${encodeURIComponent(eventId)}/publish`);
export const unpublishEvent = (eventId) => request('POST', `/api/events/${encodeURIComponent(eventId)}/unpublish`);
