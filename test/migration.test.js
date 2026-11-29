// A database file made by Build 5 (no password_hash column) must still open, keep its data, and accept logins.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/db/connection.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';

describe('upgrading an older database file', () => {
  it('adds users.password_hash, keeps the old rows, and can be opened twice', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'migrate-'));
    const file = join(directory, 'old.db');
    try {
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE, name TEXT, role TEXT NOT NULL DEFAULT 'attendee', created_at TEXT);
                INSERT INTO users (id) VALUES ('legacy-user');`);
      old.close();

      for (let i = 0; i < 2; i += 1) {
        const repository = createSqliteRepository(openDatabase(file));
        assert.equal((await repository.users.get('legacy-user')).id, 'legacy-user');
        if (i === 0) {
          await repository.users.create({ id: 'u2', email: 'a@example.com', role: 'attendee', passwordHash: 'scrypt$x', createdAt: '2026-11-20T00:00:00.000Z' });
        }
        assert.equal((await repository.users.getByEmail('a@example.com')).passwordHash, 'scrypt$x');
        repository.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
