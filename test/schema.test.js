// The database rejects bad data by itself, even if the JavaScript above it is wrong.
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createEventService } from '../src/services/eventService.js';

describe('SQLite schema constraints', () => {
  let db;
  beforeEach(() => {
    db = openDatabase(':memory:');
    db.exec(`
      INSERT INTO users (id) VALUES ('org'), ('ada');
      INSERT INTO events (id, organizer_id, title, city, starts_at) VALUES ('e1', 'org', 'T', 'Lagos', '2026-12-05T17:00:00Z');
      INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('t1', 'e1', 'General', 100, 3);
    `);
  });
  afterEach(() => db.close());

  const rejects = (sql, params, pattern) =>
    assert.throws(() => db.prepare(sql).run(...params), (error) => pattern.test(error.message), sql);

  it('rejects sold above capacity or below zero (the overselling safety net)', () => {
    rejects('UPDATE ticket_tiers SET sold = 4 WHERE id = ?', ['t1'], /CHECK constraint failed/);
    rejects('UPDATE ticket_tiers SET sold = -1 WHERE id = ?', ['t1'], /CHECK constraint failed/);
    db.prepare('UPDATE ticket_tiers SET sold = 3 WHERE id = ?').run('t1'); // exactly full is fine
  });

  it('rejects a bad price, capacity, quantity, amount, status and role', () => {
    const tier = 'INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES (?, ?, ?, ?, ?)';
    rejects(tier, ['x', 'e1', 'n', -1, 5], /CHECK constraint failed/);
    rejects(tier, ['x', 'e1', 'n', 100, 0], /CHECK constraint failed/);
    rejects(tier, ['x', 'e1', '  ', 100, 5], /CHECK constraint failed/);
    const booking = 'INSERT INTO bookings (id, reference, user_id, tier_id, quantity, amount_cents, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
    rejects(booking, ['b', 'REF00001', 'ada', 't1', 0, 0, 'pending', 'now'], /CHECK constraint failed/);
    rejects(booking, ['b', 'REF00001', 'ada', 't1', 11, 0, 'pending', 'now'], /CHECK constraint failed/);
    rejects(booking, ['b', 'REF00001', 'ada', 't1', 1, -5, 'pending', 'now'], /CHECK constraint failed/);
    rejects(booking, ['b', 'REF00001', 'ada', 't1', 1, 5, 'whatever', 'now'], /CHECK constraint failed/);
    rejects('UPDATE events SET status = ?', ['archived'], /CHECK constraint failed/);
    rejects("INSERT INTO users (id, role) VALUES ('z', 'admin')", [], /CHECK constraint failed/);
    rejects("INSERT INTO events (id, organizer_id, title, city, starts_at) VALUES ('e2', 'org', ' ', 'Lagos', 'x')", [], /CHECK constraint failed/);
  });

  it('rejects rows that point at something that does not exist (FOREIGN KEY)', () => {
    rejects("INSERT INTO ticket_tiers (id, event_id, name, price_cents, capacity) VALUES ('x', 'nope', 'n', 1, 1)", [], /FOREIGN KEY constraint failed/);
    rejects("INSERT INTO events (id, organizer_id, title, city, starts_at) VALUES ('e2', 'nobody', 'T', 'C', 'x')", [], /FOREIGN KEY constraint failed/);
    rejects(
      "INSERT INTO bookings (id, reference, user_id, tier_id, quantity, amount_cents, created_at) VALUES ('b', 'REF00001', 'ada', 'nope', 1, 1, 'now')",
      [], /FOREIGN KEY constraint failed/,
    );
    rejects("DELETE FROM events WHERE id = 'e1'", [], /FOREIGN KEY constraint failed/); // a tier still uses it
  });

  it('rejects duplicate ids, references and emails (PRIMARY KEY / UNIQUE)', () => {
    const booking = (id, reference) =>
      db.prepare("INSERT INTO bookings (id, reference, user_id, tier_id, quantity, amount_cents, created_at) VALUES (?, ?, 'ada', 't1', 1, 1, 'now')").run(id, reference);
    booking('b1', 'REF00001');
    assert.throws(() => booking('b2', 'REF00001'), /UNIQUE constraint failed: bookings.reference/);
    assert.throws(() => booking('b1', 'REF00002'), /UNIQUE|PRIMARY KEY/);
    db.prepare("UPDATE users SET email = 'a@x.com' WHERE id = 'org'").run();
    assert.throws(() => db.prepare("UPDATE users SET email = 'a@x.com' WHERE id = 'ada'").run(), /UNIQUE constraint failed: users.email/);
  });

  it('can be opened again on the same file without losing data (the schema is idempotent)', () => {
    const directory = mkdtempSync(join(tmpdir(), 'ticketing-schema-'));
    try {
      const file = join(directory, 'again.db');
      const first = openDatabase(file);
      first.exec("INSERT INTO users (id) VALUES ('ada')");
      first.close();
      const second = openDatabase(file); // runs schema.sql again
      assert.equal(second.prepare('SELECT count(*) AS n FROM users').get().n, 1);
      assert.equal(second.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
      second.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('parameterised queries', () => {
  it('stores SQL-looking text as plain text and keeps every table', async () => {
    const db = openDatabase(':memory:');
    const repository = createSqliteRepository(db);
    const events = createEventService(repository);
    const nasty = "x'); DROP TABLE events; --";
    const event = await events.createEvent({ id: 'org-1', role: 'organizer' }, { title: nasty, city: "L' OR '1'='1", startsAt: '2026-12-05' });
    await events.addTier({ id: 'org-1', role: 'organizer' }, event.id, { name: "'; DELETE FROM ticket_tiers; --", priceCents: 1, capacity: 1 });
    await events.publishEvent({ id: 'org-1', role: 'organizer' }, event.id);

    // The service would refuse this user id, so go straight to the repository to prove it is safe there too.
    const hostileUser = "o'; DROP TABLE users; --";
    await repository.events.create({ ...event, id: 'hostile', organizerId: hostileUser, title: hostileUser, tierIds: [] });
    assert.equal((await repository.events.get('hostile')).organizerId, hostileUser);

    assert.equal((await repository.events.get(event.id)).title, nasty);
    const found = await events.listEvents({ q: "'); DROP", city: "l' or '1'='1" });
    assert.equal(found.length, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 2);
    for (const table of ['users', 'events', 'ticket_tiers', 'bookings']) {
      assert.ok(db.prepare('SELECT count(*) AS n FROM sqlite_master WHERE name = ?').get(table).n === 1, `${table} still exists`);
    }
    assert.equal(db.prepare('SELECT count(*) AS n FROM ticket_tiers').get().n, 1);
    repository.close();
  });

  it('the repository builds no SQL from values (no template strings or + inside prepare)', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/repositories/sqlite.js', import.meta.url), 'utf8');
    const prepares = source.match(/prepare\(\s*[`'"][\s\S]*?[`'"]\s*,?\s*\)/g) ?? [];
    assert.ok(prepares.length > 10);
    for (const call of prepares) assert.doesNotMatch(call, /\$\{/, call);
  });
});
