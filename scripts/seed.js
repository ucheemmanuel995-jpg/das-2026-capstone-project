// Run with: npm run seed
// Fills the database with a few published events, ONCE. Run it again and it does nothing.
// DATABASE_PATH=other.db npm run seed   to seed a different file.

import { DATABASE_PATH } from '../src/config.js';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createAuthService } from '../src/services/authService.js';
import { createEventService } from '../src/services/eventService.js';

const repository = createSqliteRepository(openDatabase(DATABASE_PATH));

if ((await repository.events.list()).length > 0) {
  console.log(`${DATABASE_PATH} already has events, so nothing was added.`);
} else {
  const events = createEventService(repository);
  // Demo accounts (development only: the password is public, in this file). The secret is not used to
  // issue tokens here, only to satisfy the service's constructor.
  const DEMO_PASSWORD = 'demo-password-1';
  const auth = createAuthService(repository, { secret: 'seed-script-only-secret-not-used-0123456', allowStaffSignup: true });
  const demo = {};
  for (const [email, role, name] of [
    ['organizer@example.com', 'organizer', 'Demo Organizer'],
    ['ada@example.com', 'attendee', 'Ada (demo attendee)'],
    ['staff@example.com', 'staff', 'Demo Door Staff'],
  ]) {
    demo[role] = (await auth.signup({ email, password: DEMO_PASSWORD, role, name })).user;
  }
  const organizer = { id: demo.organizer.id, role: 'organizer' };
  const samples = [
    {
      event: { title: 'Lagos Tech Meetup', city: 'Lagos', venue: 'Yaba Hub', startsAt: '2026-12-05T17:00:00Z' },
      tiers: [
        { name: 'General', priceCents: 500_000, capacity: 100 },
        { name: 'VIP', priceCents: 2_000_000, capacity: 10 },
      ],
    },
    {
      event: { title: 'Abuja Jazz Night', city: 'Abuja', venue: 'Jabi Lake', startsAt: '2026-12-12T19:00:00Z' },
      tiers: [{ name: 'General', priceCents: 300_000, capacity: 200 }],
    },
    {
      event: { title: 'Port Harcourt Food Fair', city: 'Port Harcourt', venue: 'Pleasure Park', startsAt: '2026-12-19T11:00:00Z' },
      tiers: [{ name: 'Entry', priceCents: 0, capacity: 500 }],
    },
  ];
  for (const { event, tiers } of samples) {
    const created = await events.createEvent(organizer, event);
    for (const tier of tiers) await events.addTier(organizer, created.id, tier);
    await events.publishEvent(organizer, created.id);
    console.log(`Added "${created.title}" with ${tiers.length} tier(s).`);
  }
  console.log(`Demo logins (password ${DEMO_PASSWORD}): organizer@example.com, ada@example.com, staff@example.com`);
}
repository.close();
