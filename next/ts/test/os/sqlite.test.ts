// core/os/sqlite.ts on every platform (the os-adapters job): the database opens on the port's own path form, is written in WAL
// with a busy timeout, and a closed handle leaves nothing that keeps the files from being moved or removed (Windows holds an
// open file).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../../src/core/os/paths.ts";
import { openDb } from "../../src/core/os/sqlite.ts";
import { tmpDir } from "../helpers.ts";

test("openDb: a database at the port's path form, WAL and a busy timeout, and removable once closed", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "jig.db");
  const db = openDb(paths.fromOs(file));
  assert.equal((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  assert.equal((db.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout, 2000);
  db.exec("CREATE TABLE t (x INTEGER)");
  db.prepare("INSERT INTO t VALUES (?)").run(7);
  db.close();
  const again = openDb(paths.fromOs(file));
  assert.equal((again.prepare("SELECT x FROM t").get() as { x: number }).x, 7);
  again.close();
  fs.renameSync(file, `${file}.moved`);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(fs.existsSync(dir), false);
});

test("openDb: a file that is no database throws, and leaves no handle behind", (t) => {
  const dir = tmpDir(t);
  const file = path.join(dir, "jig.db");
  fs.writeFileSync(file, "this is not a database, and it is long enough to have a header that SQLite reads\n".repeat(20));
  assert.throws(() => openDb(paths.fromOs(file)));
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(fs.existsSync(dir), false);
});
