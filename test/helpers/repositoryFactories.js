// The same tests run against every repository, which is what "same methods" has to mean.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/db/connection.js';
import { createMemoryRepository } from '../../src/repositories/memory.js';
import { createSqliteRepository } from '../../src/repositories/sqlite.js';
import { openTursoDatabase } from '../../src/db/tursoConnection.js';
import { createTursoRepository } from '../../src/repositories/turso.js';

// Each factory returns { repository, db?, close() }.
export const backends = [
  ['memory', () => ({ repository: createMemoryRepository(), close() {} })],
  [
    'sqlite',
    () => {
      const db = openDatabase(':memory:');
      const repository = createSqliteRepository(db);
      return { repository, db, close: () => repository.close() };
    },
  ],
  // The Turso repository, run against a throw-away LOCAL libSQL file (file: URL). It uses the same
  // @libsql/client code path as the hosted database but needs no account, URL or token, and never
  // touches real data. makeBackend() may return a Promise: callers `await` it.
  [
    'turso',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ticketing-turso-'));
      const url = `file:${join(directory, 'test.db').replaceAll('\\', '/')}`;
      const db = await openTursoDatabase(url);
      const repository = createTursoRepository(db);
      return {
        repository,
        db,
        async close() {
          repository.close();
          await new Promise((resolve) => setTimeout(resolve, 50));
          try {
            rmSync(directory, {
              recursive: true,
              force: true,
              maxRetries: 5,
              retryDelay: 100,
            });
          } catch (error) {
            if (error?.code !== 'EPERM') throw error;
          }
        },
      };
    },
  ],
];
