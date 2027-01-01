// The team renamed the base branch in main's config, and a task's branch cut before still names main: main stays the base
// branch for it (core/task/basebranch.ts; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { PR, configSet, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

/** origin's main names `develop` as the base branch; task/T-1 does not have that commit. */
async function renamedOnMain(t: TestCtx): Promise<string> {
  const dir = await staging(t);
  git(dir, "checkout", "-q", "main");
  configSet(dir, "git.base_branch", "develop");
  git(dir, "commit", "-q", "-m", "develop is the base now", "--", ".ai/config.yaml");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "checkout", "-q", "task/T-1");
  configSet(dir, "git.base_branch", "main");
  return dir;
}

async function gates(run: ReturnType<typeof shipRun>) {
  const sh = run.shipment();
  const lv = await sh.level();
  assert.ok(!("rc" in lv), run.err());
  const f = await sh.gates(lv);
  assert.ok(!("rc" in f), run.err());
  return f;
}

test("a task still goes through the staging branch", async (t) => {
  const dir = await renamedOnMain(t);
  const f = await gates(shipRun(t, dir));
  assert.deepEqual([f.staging, f.base], ["staging", "main"]);
});

test("a round into main is still a promotion, and auto-merge is asked of main", async (t) => {
  const dir = await renamedOnMain(t);
  round(dir, "main");
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  assert.equal((await gates(run)).into, "promotion");

  localSet(dir, "agent.git", "push");
  const before = headOf(dir);
  const again = shipRun(t, dir);
  openInto(again.stub, "main");
  again.stub.heads = `main\t${PR}\t`;
  again.stub.auto = "on";
  const r = await again.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "auto-merge is on for the pull request of task/T-1 into main");
  assert.equal(headOf(dir), before);
});
