// The one door to SQLite (`node:sqlite`, a module of Node itself: no dependency). A database is files and locks of the operating
// system (`jig.db`, its `-wal` and `-shm`), so it is opened here, in core/os, and reached only through core/storage
// (adr-20261130-the-typescript-port-reaches-the-os-only-through-core-os; test/architecture.test.ts holds both).
//
// It is also the lock under a task's writes (lockFile): no database is kept in that file.
//
// The module is taken from the process when a database is opened, not imported at the top: a command that never opens one does not
// load it. Only the constructor and `exec`, `prepare`, `run`/`get`/`all` and `close` are used, so the floor of Node's version
// stays what `jig` declares.

import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { sleepMs, writeDenied } from "./files.ts";
import { paths } from "./paths.ts";

export type Db = DatabaseSync;

/**
 * Puts the database in WAL mode. The switch, which only the processes that find a new database make, is refused at once while
 * another holds a lock: SQLite runs no busy handler for it. So it is waited for here, the same two seconds as a write.
 */
function writeAhead(db: Db): void {
  const deadline = Date.now() + 2000;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      return;
    } catch (e) {
      // SQLITE_BUSY, whatever its extended code says.
      if (((e as { errcode?: number }).errcode ?? 0) % 256 !== 5 || Date.now() >= deadline) throw e;
      sleepMs(10);
    }
  }
}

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
    db.exec("PRAGMA busy_timeout = 2000;");
    writeAhead(db);
    db.exec("PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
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
 *
 * A read of a database in WAL mode leaves `-wal` and `-shm` beside it. With `immutable` none is made: the file is read as it
 * is, which is right only while there is no log to read, so whoever asks for it has seen that there is none.
 */
export function openDbReadOnly(file: string, opts: { readonly immutable?: boolean } = {}): Db {
  const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite");
  let target: string | URL = paths.toOs(file);
  if (opts.immutable === true) {
    target = pathToFileURL(target);
    target.searchParams.set("immutable", "1");
  }
  const db = new Database(target, { readOnly: true });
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

export type FileLock =
  | { readonly state: "taken"; release(): void }
  | { readonly state: "busy" }
  | { readonly state: "cannot"; readonly why: "read-only" | "damaged" | "other"; readonly message: string };

/**
 * A lock of the operating system on `file`, made empty when it is missing: `BEGIN IMMEDIATE` on a database that is never
 * written, so nothing is added to the file or beside it, and the system frees it when its holder ends, however it ends.
 * `release` gives it back. "busy" when another connection still holds it after `waitMs`.
 *
 * Nothing in a process that holds it may open `file` through `node:fs`: on macOS and Linux closing such a file drops the
 * lock. So the right to write is asked before the lock, by `access`: on a read-only file SQLite grants the lock to two.
 */
export function lockFile(file: string, waitMs: number): FileLock {
  if (writeDenied(file)) return { state: "cannot", why: "read-only", message: "not writable" };
  let db: DatabaseSync | undefined;
  try {
    const { DatabaseSync: Database } = process.getBuiltinModule("node:sqlite");
    db = new Database(paths.toOs(file));
    // The journal stays in memory: nothing is ever written, and a journal file beside the lock would be left by a kill.
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(waitMs))}; PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE;`);
  } catch (e) {
    closeQuietly(db);
    // The low byte of SQLite's extended code: 5 SQLITE_BUSY, 11 SQLITE_CORRUPT, 26 SQLITE_NOTADB.
    const code = ((e as { errcode?: number }).errcode ?? 0) & 0xff;
    if (code === 5) return { state: "busy" };
    return { state: "cannot", why: code === 11 || code === 26 ? "damaged" : "other", message: e instanceof Error ? e.message : String(e) };
  }
  const held = db;
  return {
    state: "taken",
    release: () => {
      try {
        held.exec("ROLLBACK");
      } catch {
        // closing drops the lock all the same
      }
      closeQuietly(held);
    },
  };
}

function closeQuietly(db: DatabaseSync | undefined): void {
  try {
    db?.close();
  } catch {
    // The first error is the one to report.
  }
}
