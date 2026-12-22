/**
 * A database handle that counts the calls made through it and passes each one on unchanged.
 *
 * The dev server uses it for /dev/stats, so a test can show that nothing reaches the database
 * while nothing changes (on the hosted service the database is paid for by the hour it is awake).
 * It holds no SQL of its own: like the drivers beside it, it executes only what it is given.
 */
import type { Db } from './types.js';

export function countingDb(db: Db, onCall: () => void): Db {
  return {
    query: (sql, params) => {
      onCall();
      return db.query(sql, params);
    },
    transaction: (fn) => db.transaction((tx) => fn(countingDb(tx, onCall))),
    exec: (script) => {
      onCall();
      return db.exec(script);
    },
    close: () => db.close(),
  };
}
