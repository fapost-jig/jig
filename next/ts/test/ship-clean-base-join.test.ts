// A merge of the base branch still in progress when `jig task ship` runs on the staging flow (convention-test-layers,
// layer 2), whole: the ship's commit concludes it. One of the staging branch is ship-clean-join.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { landBase, localSet, rev } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";
import { git, writeFile } from "./kit.ts";

const base = landBase("unshipped");

test("a merge of the base branch in progress is taken: the commit has both parents and the pull request goes into staging", async (t) => {
  const dir = await base(t);
  git(dir, "reset", "-q");
  git(dir, "checkout", "-q", "main");
  writeFile(dir, "base.txt", "base\n");
  git(dir, "add", "base.txt");
  git(dir, "commit", "-q", "-m", "main: released work");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "task/T-1");
  git(dir, "merge", "-q", "--no-ff", "--no-commit", "main");
  git(dir, "add", "ship.txt");
  localSet(dir, "agent.git", "pr");
  const stub = new Stub(dir);
  const r = await shipRun(t, dir, { stub }).ship();
  assert.equal(r.rc, 0, r.all);
  lacks(r.all, "carries");
  has(r.out, "committed ");
  assert.equal(rev(dir, "HEAD^2"), rev(dir, "main"));
  has(stub.createArgv ?? "", "--base\nstaging\n");
});
