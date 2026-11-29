// Who is logged in, kept in sessionStorage (it ends when the tab closes). Storage can be blocked or throw,
// so every access is wrapped; if it fails the person simply has to log in again.
// The token is only ever sent by api.js. Hiding a link here is a convenience: the SERVER decides what is allowed.

const KEY = 'ticketing.session';

export function getSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY));
    return saved && typeof saved.token === 'string' && saved.user ? saved : null;
  } catch {
    return null;
  }
}

export function saveSession(session) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ token: session.token, user: session.user }));
  } catch {
    /* storage blocked: the person will be asked to log in again on the next page */
  }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}

// Only same-site paths are allowed as a "go back here after login" target (no open redirect).
export function safeNext(value, fallback = '/') {
  return typeof value === 'string' && /^\/(?![/\\])[^\s]*$/.test(value) ? value : fallback;
}

export function loginUrl() {
  return `/login.html?next=${encodeURIComponent(location.pathname + location.search)}`;
}
