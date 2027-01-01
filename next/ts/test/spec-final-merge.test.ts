// `jig spec ship` of an epic's final pull request that the run merges (convention-test-layers, layer 2), whole: a release
// epic with an `Issue:` line, in an unattended run at `agent.git: merge`. Who merges is spec-final-decide.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { specShipRun } from "./epic-kit.ts";
import { PR, rev } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { finalEpic, forgeOf } from "./spec-final-kit.ts";
import { git } from "./kit.ts";

const epic = finalEpic({ release: "patch", issue: "PROJ-12" });

test("it goes in with a merge commit at the shipped commit only, names the epic's issue, and leaves the finish branch behind and the epic", async (t) => {
  const dir = await epic(t);
  const { stub } = forgeOf(dir);
  const message = fs.readFileSync(path.join(dir, "msg.txt"), "utf8");
  const r = await specShipRun(dir, stub);
  assert.equal(r.rc, 0, r.all);
  has(r.out, "mode: final");
  has(r.out, "release: patch\n");
  has(r.out, "spec ship: issue PROJ-12 added to the message's first line");
  has(r.out, `merged ${PR}`);
  // The shipped commit from HEAD's reflog: after the merge this checkout is back on main and the finish branch is gone.
  const shipped = git(dir, "log", "-g", "-1", "--format=%H", "--grep=Finish epic x", "HEAD").trim();
  assert.equal(git(dir, "log", "-1", "--format=%s", shipped).trim(), "PROJ-12 Finish epic x");
  has(stub.createArgv ?? "", "--title\nPROJ-12 Finish epic x\n");
  assert.equal(fs.readFileSync(path.join(dir, "msg.txt"), "utf8"), message);
  has(stub.mergeArgv ?? "", `--match-head-commit\n${shipped}\n`);
  has(stub.mergeArgv ?? "", "--merge\n");
  lacks(stub.mergeArgv ?? "", "--admin");
  lacks(stub.mergeArgv ?? "", "--auto");
  has(stub.createArgv ?? "", "--base\nmain\n");
  lacks(stub.createArgv ?? "", "--draft");
  has(r.out, "spec ship: back on main");
  has(r.out, "spec ship: deleted branch finish/x");
  assert.equal(git(dir, "symbolic-ref", "--short", "HEAD").trim(), "main");
  assert.equal(git(dir, "for-each-ref", "refs/heads/finish").trim(), "");
  assert.notEqual(rev(dir, "refs/heads/epic/x"), "");
});
