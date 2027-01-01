// `git.staging_land: external`, where CI lands the branch (convention-test-layers, layer 2), whole: Jig pushes the task's
// branch, opens no pull request, merges nothing and asks the forge nothing, and it still judges what the branch carries.
// staging-flow-external-held.test.ts has what it does not send.

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { landBase, remoteRef, rev, taskFile } from "./land-kit.ts";
import { Hist, has, lacks } from "./promote-kit.ts";
import { finding } from "./receipt-kit.ts";
import { externalLand, headOf, originHas, shipRun } from "./ship-kit.ts";
import { git } from "./kit.ts";

const base = landBase("unshipped");

test("the branch is pushed, the minor findings are deferred, and nothing is opened, merged or asked", async (t) => {
  const dir = await base(t);
  externalLand(dir, "merge");
  fs.writeFileSync(taskFile(dir, "findings"), finding("F1", "P2", "open", "src/a.sh:12", "no test") + finding("F2", "P3", "open", "-", "a nit"));
  // CI owns the landing: no local staging branch is needed.
  git(dir, "branch", "-q", "-D", "staging");
  const staging = remoteRef(dir, "refs/heads/staging");
  const stub = new Stub(dir);
  const run = shipRun(t, dir, { stub });
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "task ship: deferred F1 F2\n");
  has(r.out, "pushed task/T-1");
  has(r.out, "stopped at push: git.staging_land is external, so CI lands task/T-1 on staging; no pull request opened");
  lacks(r.out, "pr https://");
  assert.ok(originHas(dir, "task/T-1"));
  assert.equal(remoteRef(dir, "refs/heads/staging"), staging);
  assert.deepEqual(run.ctx.forge.calls, []);
  assert.equal(stub.createArgv, undefined);
});

test("a clone that has no staging ref of its own still sees that the branch carries staging", async (t) => {
  const dir = await base(t);
  externalLand(dir, "push");
  new Hist("fixture").commit("staging", "staging: another task", { "staging.txt": "another task\n" }).apply(dir);
  git(dir, "push", "-q", "origin", "staging");
  git(dir, "reset", "-q");
  git(dir, "merge", "-q", "--no-ff", "--no-edit", rev(dir, "refs/heads/staging"));
  git(dir, "add", "ship.txt");
  git(dir, "branch", "-q", "-D", "staging");
  git(dir, "update-ref", "-d", "refs/remotes/origin/staging");
  const before = headOf(dir);
  const r = await shipRun(t, dir).ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "through a merge of staging into the branch");
  assert.equal(headOf(dir), before);
  assert.ok(!originHas(dir, "task/T-1"), "nothing pushed");
});
