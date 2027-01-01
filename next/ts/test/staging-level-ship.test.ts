// `jig task ship` under agent.git_staging (convention-test-layers, layer 2), whole: a clone at `agent.git: none` whose
// staging level is `merge` commits, opens the pull request into the staging branch and lands it. The levels themselves are
// staging-level.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { PR, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const base = landBase("unshipped");

test("a staging level of merge raises agent.git none to a ship that lands the task on the staging branch", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git", "none");
  localSet(dir, "agent.git_staging", "merge");
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  stub.base = "staging";
  const r = await shipRun(t, dir, { stub }).ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "task ship: git level merge (agent.git_staging)");
  has(r.out, `landed ${PR} on staging (merged on the forge)`);
  has(stub.createArgv ?? "", "--base\nstaging\n");
  assert.notEqual(stub.mergeArgv, undefined);
});
