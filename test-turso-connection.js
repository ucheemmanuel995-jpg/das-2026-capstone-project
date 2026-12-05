import { openTursoDatabase } from './src/db/tursoConnection.js';

const db = await openTursoDatabase(
  process.env.TURSO_DATABASE_URL,
  process.env.TURSO_AUTH_TOKEN,
);

try {
  const tables = await db.execute(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  );

  const fk = await db.execute('PRAGMA foreign_keys');

  console.log('Turso connection: successful');
  console.log('Tables:', tables.rows.map((row) => row.name).join(', '));
  console.log(
    'Foreign keys enabled:',
    Number(fk.rows[0]?.foreign_keys) === 1,
  );
} finally {
  db.close();
}
