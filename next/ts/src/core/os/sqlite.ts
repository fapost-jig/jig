// The one door to SQLite (`node:sqlite`, a module of Node itself: no dependency). A database is files and locks of the operating
// system (`jig.db`, its `-wal` and `-shm`), so it is opened here, in core/os, and reached only through core/storage
// (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os; test/architecture.test.ts holds both).
//
// The module is taken from the process when a database is opened, not imported at the top: a command that never opens one does not
// load it. Only the constructor and `exec`, `prepare`, `run`/`get`/`all` and `close` are used, so the floor of Node's version
// stays what `jig` declares.

import type { DatabaseSync } from "node:sqlite";
import { paths } from "./paths.ts";

export type Db = DatabaseSync;

/**
 * Opens (creating when missing) the database at `file`. The settings are made to be written by several short processes at
 * once: a writer waits two seconds for another instead of failing, the write-ahead log lets readers go on while one writes,
 * and `synchronous = NORMAL` is safe with it. Whoever opens it closes it after one operation: a handle kept open would keep
 * the file from being moved or deleted on Windows. Throws what SQLite throws, a file that is no database included.
 */
export function openDb(file: string): Db {
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite");
  const db = new Database(paths.toOs(file));
  try {
    db.exec("PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
  } catch (e) {
    try {
      db.close();
    } catch {
      // The first error is the one to report.
    }
    throw e;
  }
  return db;
}

/**
 * Opens an existing database only to read it: no row, no schema and no setting of it changes, and none is created. A write by
 * another process goes on beside it (the log is write-ahead). Whoever opens it closes it after one operation. Throws what SQLite
 * throws, a missing file included.
 */
export function openDbReadOnly(file: string): Db {
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite");
  const db = new Database(paths.toOs(file), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 200;");
  } catch (e) {
    try {
      db.close();
    } catch {
      // The first error is the one to report.
    }
    throw e;
  }
  return db;
}
