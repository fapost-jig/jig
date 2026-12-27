// A knowledge decision that takes origin's base in goes on origin's tip of `knowledge/decisions` when the branch here is behind it
// (core/owntree/owntree.ts; convention-test-layers, layer 2). The branch only origin has is owntree-base-cut.test.ts, when the base
// is taken in owntree-base-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone, waits } from "./owntree-base-kit.ts";

test("taking the base in goes on origin's tip when the local branch is behind it, with the branch held by the tree", async (t) => {
  const c = await clone(t, "moved", "push");
  // Origin holds one more decision than the branch here.
  const behind = c.tip();
  c.git("checkout", "-q", BRANCH);
  await waits(c.dir, "push", "accept", "feature-beta");
  const sent = c.tip();
  c.git("branch", "-f", BRANCH, behind);
  c.recordHead();
  const w = await c.decided("reject", "feature-gamma");
  assert.equal(c.held(), `refs/heads/${BRANCH}`, "the tree held the branch through the merge, not a detached HEAD");
  assert.equal(w.pushed, true);
  assert.deepEqual(c.parents(), [sent, c.tip("origin/main")]);
  assert.equal(c.git("--git-dir=origin.git", "rev-parse", BRANCH), c.tip());
  assert.deepEqual([c.status("alpha"), c.status("beta"), c.status("gamma")], ["active", "active", "rejected"]);
  c.gone();
});
