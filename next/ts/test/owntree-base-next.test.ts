// A knowledge decision the branch `knowledge/decisions` has what it needs for goes on top of it, unmerged: when origin's base moved,
// and after a decision that took the base in (core/knowledge/decide.ts, core/owntree/owntree.ts; convention-test-layers, layer 2). After
// the branch landed is owntree-base-landed.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone, publish } from "./owntree-base-kit.ts";
import { writeFile } from "./kit.ts";

test("a decision the branch has what it needs for goes on top, unmerged, when the base moved", async (t) => {
  const c = await clone(t, "waiting");
  const before = c.tip();
  writeFile(c.dir, "docs/y.md", "more\n");
  publish(c.dir, "base moves");
  await c.decided("accept", "feature-beta");
  assert.deepEqual(c.parents(), [before]);
  assert.equal(c.git("merge-base", BRANCH, "origin/main"), c.tip("origin/main~1"), "a decision that needed nothing from the base took it in");
  c.gone();
});

test("while the branch waits, the next decision goes on top of it, unmerged", async (t) => {
  const c = await clone(t, "moved");
  await c.decided("reject", "feature-gamma");
  const before = c.tip();
  await c.decided("accept", "feature-beta");
  assert.deepEqual(c.parents(), [before]);
  c.gone();
});
