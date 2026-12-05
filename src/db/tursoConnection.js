
import { readFileSync } from 'node:fs';
import { createClient } from '@libsql/client';

const SCHEMA = readFileSync(
  new URL('./schema.sql', import.meta.url),
  'utf8',
);

// Keep the same migrations as the existing SQLite connection.
const ADDED_COLUMNS = [
  ['users', 'password_hash', 'TEXT'],
  ['bookings', 'expires_at', 'TEXT'],
  ['bookings', 'cancel_reason', 'TEXT'],
  ['bookings', 'refund_cents', 'INTEGER'],
  ['bookings', 'refund_id', 'TEXT'],
  ['bookings', 'checked_in_at', 'TEXT'],
  ['bookings', 'checked_in_by', 'TEXT'],
];

export async function openTursoDatabase(url, authToken) {
  // A hosted database needs both. A local file: URL (used by the automated tests) needs neither.
  const isLocalFile = typeof url === 'string' && url.startsWith('file:');
  if (!url || (!authToken && !isLocalFile)) {
    throw new Error('TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required');
  }

  const client = createClient({
    url,
    ...(authToken && { authToken }),
  });

  try {
    // Enable foreign-key enforcement for this connection.
    await client.execute('PRAGMA foreign_keys = ON');

    // Create tables and indexes from the existing project schema.
    await client.executeMultiple(SCHEMA);

    // Apply any columns added in later project builds.
    for (const [table, column, definition] of ADDED_COLUMNS) {
      const result = await client.execute(`PRAGMA table_info(${table})`);

      const exists = result.rows.some(
        (row) => row.name === column,
      );

      if (!exists) {
        await client.execute(
          `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`,
        );
      }
    }

    // Verify that foreign-key enforcement is active.
    const result = await client.execute('PRAGMA foreign_keys');

    if (Number(result.rows[0]?.foreign_keys) !== 1) {
      throw new Error('Turso foreign-key enforcement is not enabled');
    }

    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}
