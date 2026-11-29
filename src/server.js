import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createApplication } from './compose.js';
import {
  ALLOW_STAFF_SIGNUP, AUTH_SECRET, DATABASE_PATH, HOLD_SECONDS, IS_PRODUCTION, MAINTENANCE_INTERVAL_SECONDS, OFFER_SECONDS, PORT,
  TICKET_SECRET, TRUST_PROXY,
} from './config.js';
import { openDatabase } from './db/connection.js';
import { startMaintenance } from './jobs/maintenance.js';
import { createSqliteRepository } from './repositories/sqlite.js';

export function startServer(port = PORT, databasePath = DATABASE_PATH) {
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
  const repository = createSqliteRepository(openDatabase(databasePath));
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
  server.listen(port, () => {
    console.log(`Event ticketing server listening on port ${port} (database: ${databasePath})`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
