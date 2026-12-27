// A knowledge decision that takes origin's base in goes into the pull request that waits for `knowledge/decisions`
// (core/owntree/owntree.ts; convention-test-layers, layer 2). What the merge holds is owntree-base-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { clone } from "./owntree-base-kit.ts";

test("taking the base in joins the pull request that waits, and opens no second one", async (t) => {
  const c = await clone(t, "moved", "pr");
  const w = await c.decided("reject", "feature-gamma");
  assert.equal(w.pr, "https://github.com/example/example/pull/42");
  assert.deepEqual(c.forge.calls.filter((x) => x.includes("pr create")), []);
  assert.equal(c.parents().length, 2);
  c.gone();
});
