// A round whose pull request goes into the staging branch is never merged by a ship, whatever the level: the staging branch is
// landed by the human, past `git.staging_review` (task review-round-on-open-pr; layer 2). One into main: ship-adopted-promotion.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { PR, landBase, localSet, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const staging = landBase("unshipped");


test("a ship at merge of a round into staging pushes, holds the merge for the human and exits 0", async (t) => {
  const dir = await staging(t);
  round(dir, "staging");
  localSet(dir, "agent.git_staging", "merge");
  const run = shipRun(t, dir);
  openInto(run.stub, "staging");
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, "not merged: the pull request goes into the staging branch staging");
  lacks(r.out, `merged ${PR}`);
  assert.equal(run.stub.mergeArgv, undefined);
  assert.equal(git(dir, "rev-parse", "origin/task/T-1").trim(), headOf(dir));
});
