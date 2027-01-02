// A closed task whose findings ledger cannot be read is not purged: its findings would leave every later count with the
// workspace (convention-not-read-is-not-empty). The decision is taken before anything of the task is retired, and the next run
// after the file is readable purges it (core/housekeeping/housekeeping.ts; convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskFindings } from "../src/core/task/findings.ts";
import { clone, noLinks, run } from "./hk-kept-kit.ts";
import { coreCtx, git, writeFile } from "./kit.ts";

// Root reads a file whatever its mode, and Windows has no such mode.
const skip = noLinks.skip !== false ? noLinks.skip : process.getuid?.() === 0 ? "root reads a file whatever its mode" : false;

const LEDGER = ".ai/workspace/tasks/T-1/findings";

test("a purge waits for a findings ledger that cannot be read, and its worktree and branch stay", { skip }, async (t) => {
  const c = clone(t);
  writeFile(c.dir, LEDGER, "F1\tP1\tdeferred\tsrc/a.ts:1\tkept one\t2026-11-20\t\treview\t\n");
  const ledger = path.join(c.dir, LEDGER);
  const branch = (): string => git(c.dir, "branch", "--list", "task/T-1").trim();
  fs.chmodSync(ledger, 0);
  try {
    for (const args of [["--verbose", "--dry-run"], ["--verbose"]]) {
      const r = await run(c.dir, args);
      assert.equal(r.code, 0, r.text);
      assert.match(r.text, /T-1 status=consolidated remote=merged via=\S+ action=preserve flags=findings-unreadable/);
      assert.match(r.text, /jig: warning: housekeeping: T-1 is kept, .*\.ai\/workspace\/tasks\/T-1\/findings: EACCES: permission denied; make the file readable/);
      assert.ok(!r.text.includes(`remove worktree ${c.wt("T-1")}`), r.text);
      assert.ok(fs.existsSync(c.wt("T-1")), "the worktree is gone");
      assert.ok(fs.existsSync(path.join(c.dir, ".ai/workspace/tasks/T-1/state")), "the workspace is gone");
      assert.notEqual(branch(), "", "the task branch was deleted");
    }
    assert.match((await run(c.dir, [])).text, /its findings cannot be read.*: T-1/);
  } finally {
    if (fs.existsSync(ledger)) fs.chmodSync(ledger, 0o644);
  }

  const r = await run(c.dir);
  assert.match(r.text, /T-1 status=consolidated remote=merged via=\S+ action=purge/);
  assert.ok(!fs.existsSync(path.dirname(ledger)), "the workspace is still here");
  assert.ok(!fs.existsSync(c.wt("T-1")), "the worktree is still here");
  const listed = taskFindings(coreCtx(c.dir), ["--deferred"], () => undefined).out;
  assert.match(listed, /kept one/);
  assert.match(listed, /deferred: 1/);
});
