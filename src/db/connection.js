// Opens a SQLite database with node:sqlite (built into Node, no package to install)
// and makes sure the tables exist. node:sqlite is still marked "experimental" by Node,
// so the npm scripts pass --disable-warning=ExperimentalWarning to keep the output clean.

import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

// schema.sql describes a NEW database. A database file made by an earlier build already has the old tables,
// and CREATE TABLE IF NOT EXISTS leaves them alone, so columns added later are added here, once.
// (Names below are constants of this file, never user input.)
const ADDED_COLUMNS = [
  ['users', 'password_hash', 'TEXT'],
  ['bookings', 'expires_at', 'TEXT'],
  ['bookings', 'cancel_reason', 'TEXT'],
  ['bookings', 'refund_cents', 'INTEGER'],
  ['bookings', 'refund_id', 'TEXT'],
  ['bookings', 'checked_in_at', 'TEXT'],
  ['bookings', 'checked_in_by', 'TEXT'],
];

function migrate(db) {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!existing.some((info) => info.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
}

// path ':memory:' gives a private throw-away database (used by most tests).
export function openDatabase(path = ':memory:') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON'); // SQLite ignores FOREIGN KEY rules unless asked
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL'); // readers do not block the writer
    db.exec('PRAGMA busy_timeout = 5000'); // wait up to 5 s for another process instead of failing at once
  }
  db.exec(SCHEMA);
  migrate(db);
  return db;
}
