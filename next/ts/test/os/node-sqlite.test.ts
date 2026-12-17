// CI pins Jig's floor Node (24.15) and runs test/os on all three platforms in the `os-adapters` job. This is the
// per-platform proof that node:sqlite loads without a warning at the floor (adr-20261217-jig-needs-node-24-15). It is a
// runtime check, not an OS adapter test, placed here because only this job runs on every platform.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("node:sqlite loads and answers a query with nothing on stderr (no ExperimentalWarning)", () => {
  const script = "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); console.log(db.prepare('select 1 as x').get().x); db.close();";
  const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.replace(/\r\n/g, "\n"), "1\n");
  assert.equal(r.stderr, "");
});
