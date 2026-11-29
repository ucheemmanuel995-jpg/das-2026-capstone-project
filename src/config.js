import { fileURLToPath } from 'node:url';

// Where the SQLite file lives. Use DATABASE_PATH=:memory: for a throw-away database.
export const DATABASE_PATH =
  process.env.DATABASE_PATH || fileURLToPath(new URL('../data/ticketing.db', import.meta.url));

const portValue = process.env.PORT;
export const PORT = portValue === undefined || portValue === '' ? 3000 : Number(portValue);

if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  throw new RangeError('PORT must be an integer between 0 and 65535');
}

// Secrets come from the environment, never from the code. In production the server refuses to start without them.
// For local development a random secret is generated at startup (logins then end when the server restarts).
export const AUTH_SECRET = process.env.AUTH_SECRET || '';
export const ALLOW_STAFF_SIGNUP = process.env.ALLOW_STAFF_SIGNUP === 'true';
export const TICKET_SECRET = process.env.TICKET_SECRET || '';
export const TRUST_PROXY = process.env.TRUST_PROXY === 'true';
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Time rules, in seconds. Short values are handy for trying the expiry in a browser.
function seconds(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a positive number of seconds`);
  return value;
}
export const HOLD_SECONDS = seconds('HOLD_SECONDS', 10 * 60); // unpaid booking holds its seats
export const OFFER_SECONDS = seconds('OFFER_SECONDS', 15 * 60); // waitlist offer holds a seat
export const MAINTENANCE_INTERVAL_SECONDS = seconds('MAINTENANCE_INTERVAL_SECONDS', 30);
