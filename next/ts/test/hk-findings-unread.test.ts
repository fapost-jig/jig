// A closed task whose findings ledger cannot be read is not purged: its findings would leave every later count with the
// workspace (convention-not-read-is-not-empty). The decision is taken before anything of the task is retired. Layer 2.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { housekeeping, outOf, taskPath } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { hasBranch, treeProject, worktreeTask } from "./hk-tree-helpers.ts";
import { jig } from "./task-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";

// Root reads a file whatever its mode, and Windows has no such mode.
const skip = noSymlinks.skip || process.platform === "win32" || process.getuid?.() === 0;

const LINE = "F1\tP1\tdeferred\tsrc/a.ts:1\tkept one\t2026-11-20\t\treview\t\n";

test("a purge waits for a findings ledger that cannot be read, and its worktree and branch stay", { skip }, async (t) => {
  const dir = treeProject(t);
  const wt = await worktreeTask(dir, new Clock(), "T-1");
  const ledger = taskPath(dir, "T-1", "findings");
  fs.writeFileSync(ledger, LINE);
  fs.chmodSync(ledger, 0);
  try {
    for (const args of [["--verbose", "--dry-run"], ["--verbose"]]) {
      const r = await housekeeping(dir, args);
      const out = outOf(r);
      assert.equal(r.code, 0, out);
      assert.ok(out.includes("T-1 status=consolidated remote=merged via=ancestry action=preserve flags=findings-unreadable"), out);
      assert.match(out, /jig: warning: housekeeping: T-1 is kept, .*\.ai\/workspace\/tasks\/T-1\/findings: EACCES: permission denied; make the file readable/);
      assert.ok(!out.includes(`remove worktree ${wt}`), out);
      assert.ok(fs.existsSync(wt), "the worktree is gone");
      assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
      assert.ok(hasBranch(dir, "task/T-1"), "the task branch was deleted");
    }
    assert.match(outOf(await housekeeping(dir)), /its findings cannot be read.*: T-1/);
  } finally {
    if (fs.existsSync(ledger)) fs.chmodSync(ledger, 0o644);
  }

  const r = await housekeeping(dir, ["--verbose"]);
  assert.ok(outOf(r).includes("T-1 status=consolidated remote=merged via=ancestry action=purge"), outOf(r));
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")));
  assert.ok(!fs.existsSync(wt));
  const listed = outOf(await jig(dir, ["task", "findings", "--deferred"]));
  assert.match(listed, /kept one/);
  assert.match(listed, /deferred: 1/);
});
