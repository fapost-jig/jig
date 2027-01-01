// A task that changes the git flow itself, shipped under agent.git_staging (convention-test-layers, layer 2), whole: the
// staging branch it names is not the one the flow has, so its pull request goes into main, at agent.git's level, read
// again before anything is committed. What follows from `pr_into: main` is staging-level.test.ts and land-gates.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { configSet, landBase, localSet, stateOf } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";
import { git } from "./kit.ts";

const base = landBase("unshipped");

/** The base project with the staging branch renamed in the task's own change. */
async function changed(t: Parameters<typeof base>[0], level: string): Promise<string> {
  const dir = await base(t);
  localSet(dir, "agent.git", level);
  localSet(dir, "agent.git_staging", "merge");
  configSet(dir, "git.staging_branch", "stage");
  git(dir, "add", path.join(".ai", "config.yaml"));
  assert.match(fs.readFileSync(path.join(dir, ".ai", "config.yaml"), "utf8"), /staging_branch: stage$/m);
  return dir;
}

test("its pull request goes into main at agent.git's level, is recorded so and is not landed", async (t) => {
  const dir = await changed(t, "pr");
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  const r = await shipRun(t, dir, { stub }).ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "task ship: T-1 changes the git flow; its pull request goes into main, as on the direct flow");
  has(r.out, "task ship: git level pr (agent.git)");
  has(stub.createArgv ?? "", "--base\nmain\n");
  has(stateOf(dir), "pr_into: main\n");
  assert.equal(stub.mergeArgv, undefined);
});

test("at agent.git none the human commits: nothing is committed and no pull request is opened", async (t) => {
  const dir = await changed(t, "none");
  const before = headOf(dir);
  const stub = new Stub(dir);
  const r = await shipRun(t, dir, { stub }).ship();
  assert.equal(r.rc, 3, r.all);
  has(r.all, "task ship: agent.git is none in this clone; the human commits");
  assert.equal(headOf(dir), before);
  assert.equal(stub.createArgv, undefined);
});
