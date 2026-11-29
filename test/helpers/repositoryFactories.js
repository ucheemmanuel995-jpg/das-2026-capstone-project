// The same tests run against every repository, which is what "same methods" has to mean.
import { openDatabase } from '../../src/db/connection.js';
import { createMemoryRepository } from '../../src/repositories/memory.js';
import { createSqliteRepository } from '../../src/repositories/sqlite.js';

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
];
