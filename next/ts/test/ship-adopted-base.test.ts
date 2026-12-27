// Which pull request a round is on is asked of the forge before anything is committed: its base is recorded and its git level
// follows it, and a pull request into staging is never merged by the ship (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stateGet } from "../src/core/task/read.ts";
import { landBase, localSet, rewriteState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("a base nobody recorded is asked of the forge: a pull request into staging is recorded, ships at the staging level and is not merged", async (t) => {
  const dir = await staging(t);
  round(dir, "");
  localSet(dir, "agent.git", "pr");
  localSet(dir, "agent.git_staging", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "staging");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "goes into staging, not main");
  has(r.out, "git level merge (agent.git_staging)");
  has(r.out, "not merged: the pull request goes into the staging branch staging");
  assert.equal(run.stub.mergeArgv, undefined);
  assert.equal(run.stub.createArgv, undefined);
  assert.equal(stateGet(run.ctx, "T-1", "base_branch"), "staging");
  assert.equal(stateGet(run.ctx, "T-1", "pr_into"), "staging");
});

test("a base recorded wrong in one of the two keys is corrected in both", async (t) => {
  const dir = await staging(t);
  round(dir, "main");
  rewriteState(dir, (x) => x.replace(/^base_branch: .*$/m, "base_branch: main"));
  localSet(dir, "agent.git", "pr");
  const run = shipRun(t, dir);
  openInto(run.stub, "epic/x");
  const lv = await run.shipment().level();
  assert.ok(!("rc" in lv), run.err());
  assert.equal(stateGet(run.ctx, "T-1", "base_branch"), "epic/x");
  assert.equal(stateGet(run.ctx, "T-1", "pr_into"), "epic/x");
  has(run.out(), "goes into epic/x, not main");
});
