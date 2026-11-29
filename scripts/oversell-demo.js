// Run with: npm run oversell
// 50 people try to buy the LAST ticket at the same moment. Run twice:
//   BEFORE: seats are taken "read, check, write" (the bug).
//   AFTER:  seats are taken by one atomic SQL statement (the fix).

import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createServices } from '../src/compose.js';
import * as paymentGateway from '../src/lib/mockPaymentGateway.js';
import { withNaiveSeatTaking } from './lib/naiveSeatRepository.js';

const BUYERS = 50;

const actor = (id, role = 'attendee') => ({ id, role });
const organizer = { id: 'organizer', role: 'organizer' };

async function run(label, wrap) {
  const db = openDatabase(':memory:');
  const sqlite = createSqliteRepository(db);
  const repository = wrap(sqlite, db);
  const { eventService: events, bookingService: bookings } = createServices({ repository, paymentGateway });

  const event = await events.createEvent(organizer, { title: 'Last Ticket Show', city: 'Lagos', startsAt: '2026-12-31T20:00:00Z' });
  const tier = await events.addTier(organizer, event.id, { name: 'General', priceCents: 500_000, capacity: 1 });
  await events.publishEvent(organizer, event.id);

  // Promise.all starts all 50 requests before any of them has finished.
  const results = await Promise.allSettled(
    Array.from({ length: BUYERS }, (_, i) => bookings.bookTickets(actor(`buyer-${i}`), { tierId: tier.id, quantity: 1 })),
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  const soldOut = results.filter((r) => r.status === 'rejected' && r.reason.code === 'SOLD_OUT').length;
  const other = BUYERS - succeeded - soldOut;
  const stored = await repository.tiers.get(tier.id);
  const rows = (await repository.bookings.list()).length;

  console.log(`${label}`);
  console.log(`  capacity ${stored.capacity}, ${BUYERS} buyers`);
  console.log(`  bookings succeeded : ${succeeded}`);
  console.log(`  SOLD_OUT           : ${soldOut}${other ? `   (other errors: ${other})` : ''}`);
  console.log(`  bookings in the DB : ${rows}`);
  console.log(`  seats sold (tier)  : ${stored.sold}   ${rows > stored.capacity ? `<-- ${rows} people hold tickets for ${stored.capacity} seat(s)!` : 'ok'}\n`);
  sqlite.close();
  return { succeeded, rows };
}

console.log(`${BUYERS} people try to book the last ticket at the same moment.\n`);
const before = await run('BEFORE the fix (read, check, then write)', withNaiveSeatTaking);
const after = await run('AFTER the fix (one atomic UPDATE ... WHERE sold + ? <= capacity)', (repository) => repository);

console.log('Summary');
console.log(`  before: ${before.succeeded} of ${BUYERS} bought the one ticket`);
console.log(`  after : ${after.succeeded} of ${BUYERS} bought the one ticket`);
if (after.succeeded !== 1 || after.rows !== 1) {
  console.error('The fix did not work!');
  process.exitCode = 1;
}
