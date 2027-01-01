// A merge of the staging branch still in progress when `jig task ship` runs on the staging flow (convention-test-layers,
// layer 2), whole: refused before the commit, at git level commit too. One of the base branch is ship-clean-base-join.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { landBase, localSet } from "./land-kit.ts";
import { Hist, has } from "./promote-kit.ts";
import { headOf, originHas, shipRun } from "./ship-kit.ts";
import { git } from "./kit.ts";

const base = landBase("unshipped");

test("a merge of staging in progress is refused with nothing committed, pushed or opened", async (t) => {
  const dir = await base(t);
  new Hist("fixture").commit("staging", "staging: another task", { "staging.txt": "another task\n" }).apply(dir);
  git(dir, "reset", "-q");
  git(dir, "merge", "-q", "--no-ff", "--no-commit", "refs/remotes/origin/staging");
  git(dir, "add", "ship.txt");
  localSet(dir, "agent.git", "commit");
  const before = headOf(dir);
  const stub = new Stub(dir);
  const r = await shipRun(t, dir, { stub }).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "task ship: task/T-1 carries 1 commit(s) that main does not have, through a merge of staging into the branch (the merge in progress, not committed yet)");
  // The names the ship passed on, in the words the refusal ends with.
  has(r.all, "a conflict with staging is resolved on staging when the task lands");
  assert.equal(headOf(dir), before);
  assert.ok(!originHas(dir, "task/T-1"), "nothing pushed");
  assert.equal(stub.createArgv, undefined);
});
