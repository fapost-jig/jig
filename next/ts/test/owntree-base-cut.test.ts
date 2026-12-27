// A knowledge decision that takes origin's base in cuts `knowledge/decisions` from origin's when this clone has no such branch
// (core/owntree/owntree.ts; convention-test-layers, layer 2). A branch here behind origin's is owntree-base-branch.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone } from "./owntree-base-kit.ts";

test("taking the base in cuts the branch from origin's when it exists only there", async (t) => {
  const c = await clone(t, "moved", "push");
  const sent = c.tip();
  c.git("branch", "-q", "-D", BRANCH);
  c.recordHead();
  const w = await c.decided("reject", "feature-gamma");
  assert.equal(c.held(), `refs/heads/${BRANCH}`);
  assert.equal(w.branch, BRANCH);
  assert.deepEqual(c.parents(), [sent, c.tip("origin/main")]);
  c.gone();
});
