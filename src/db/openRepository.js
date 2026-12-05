// The ONE place that turns "which database?" into a ready repository.
// server.js calls this; nothing else decides between SQLite and Turso.
//
//   driver 'sqlite' -> node:sqlite file (or ':memory:') + createSqliteRepository  (default, local, tests, scripts)
//   driver 'turso'  -> hosted libSQL over the network + createTursoRepository    (production)
//
// The Turso modules are imported only when asked for, so the SQLite path never loads @libsql/client.

import { openDatabase } from './connection.js';
import { createSqliteRepository } from '../repositories/sqlite.js';

export async function openRepository({ driver = 'sqlite', databasePath, tursoUrl, tursoToken } = {}) {
  if (driver === 'sqlite') return createSqliteRepository(openDatabase(databasePath));

  if (driver === 'turso') {
    if (!tursoUrl || !tursoToken) {
      throw new Error('DATABASE_DRIVER=turso needs TURSO_DATABASE_URL and TURSO_AUTH_TOKEN to be set');
    }
    const { openTursoDatabase } = await import('./tursoConnection.js');
    const { createTursoRepository } = await import('../repositories/turso.js');
    return createTursoRepository(await openTursoDatabase(tursoUrl, tursoToken));
  }

  throw new Error(`Unknown database driver "${driver}" (use "sqlite" or "turso")`);
}
