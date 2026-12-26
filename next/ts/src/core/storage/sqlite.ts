// The storage side of the SQLite door: the metrics store reaches its database through here, as every read and write of Jig's
// state goes through core/storage; the open itself is core/os/sqlite.ts.

export { openDb, openDbReadOnly } from "../os/sqlite.ts";
export type { Db } from "../os/sqlite.ts";
