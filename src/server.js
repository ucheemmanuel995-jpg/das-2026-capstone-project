import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createApplication } from './compose.js';
import {
  ALLOW_STAFF_SIGNUP, AUTH_SECRET, DATABASE_DRIVER, DATABASE_PATH, HOLD_SECONDS, IS_PRODUCTION, MAINTENANCE_INTERVAL_SECONDS,
  OFFER_SECONDS, PORT, TICKET_SECRET, TRUST_PROXY, TURSO_AUTH_TOKEN, TURSO_DATABASE_URL,
} from './config.js';
import { openRepository } from './db/openRepository.js';
import { startMaintenance } from './jobs/maintenance.js';

export async function startServer(port = PORT, databasePath = DATABASE_PATH) {
  // 1. Check the secrets BEFORE opening any database, so a bad configuration fails fast and leaks nothing.
  if (IS_PRODUCTION) {
    if (AUTH_SECRET.length < 32) {
      throw new Error('AUTH_SECRET must be at least 32 characters when NODE_ENV=production');
    }
    if (TICKET_SECRET.length < 32) {
      throw new Error('TICKET_SECRET must be at least 32 characters when NODE_ENV=production');
    }
    if (AUTH_SECRET === TICKET_SECRET) {
      throw new Error('AUTH_SECRET and TICKET_SECRET must be different');
    }
  }
  let secret = AUTH_SECRET;
  if (!secret) {
    if (IS_PRODUCTION) throw new Error('AUTH_SECRET must be set (at least 32 characters) when NODE_ENV=production');
    secret = randomBytes(32).toString('hex'); // development only: logins end when the server restarts
    console.log('AUTH_SECRET is not set: using a temporary secret, so logins end when the server restarts');
  }
  let ticketSecret = TICKET_SECRET;
  if (!ticketSecret) {
    if (IS_PRODUCTION) throw new Error('TICKET_SECRET must be set (at least 32 characters, different from AUTH_SECRET) when NODE_ENV=production');
    ticketSecret = randomBytes(32).toString('hex'); // development only: tickets issued before a restart stop scanning
    console.log('TICKET_SECRET is not set: using a temporary secret, so tickets stop working when the server restarts');
  }

  // 2. Open the configured database. The server does not listen until this has finished.
  const repository = await openRepository({
    driver: DATABASE_DRIVER, databasePath, tursoUrl: TURSO_DATABASE_URL, tursoToken: TURSO_AUTH_TOKEN,
  });

  // 3. Wire the application and start listening. If anything here fails, close the database again.
  try {
    const { server, maintenance } = createApplication({
      repository,
      ticketSecret,
      trustProxy: TRUST_PROXY,
      auth: { secret, allowStaffSignup: ALLOW_STAFF_SIGNUP },
      holdSeconds: HOLD_SECONDS,
      offerSeconds: OFFER_SECONDS,
    });
    // Expire unpaid holds and waitlist offers on a timer (tests call maintenance.run() directly instead).
    const stopMaintenance = startMaintenance(maintenance, MAINTENANCE_INTERVAL_SECONDS);
    server.on('close', () => {
      stopMaintenance();
      repository.close();
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const where = DATABASE_DRIVER === 'turso' ? 'Turso (hosted)' : databasePath;
    console.log(`Event ticketing server listening on port ${server.address().port} (database: ${where})`);
    return server;
  } catch (error) {
    await repository.close();
    throw error;
  }
}

// Stop taking new requests, let running ones finish, then close the database (the 'close' handler above).
export function installShutdownHandlers(server, { timeoutMs = 10_000, exit = process.exit } = {}) {
  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received: shutting down`);
    const force = setTimeout(() => {
      console.error('Shutdown took too long: forcing exit');
      exit(1);
    }, timeoutMs);
    force.unref();
    server.close(() => exit(0));
    server.closeIdleConnections?.();
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    installShutdownHandlers(await startServer());
  } catch (error) {
    console.error(`Server failed to start: ${error.message}`); // message only: never print the environment
    process.exit(1);
  }
}
