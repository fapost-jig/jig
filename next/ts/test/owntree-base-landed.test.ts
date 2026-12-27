// The knowledge decision after the pull request of `knowledge/decisions` landed (core/owntree/owntree.ts; convention-test-layers, layer 2):
// on a branch of a new name once it was squashed into the base, on the same branch fast-forwarded once it was merged. While the
// branch waits is owntree-base-next.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone } from "./owntree-base-kit.ts";

test("after the pull request is squashed into the base, the next decision cuts a new branch name", async (t) => {
  const c = await clone(t, "taken", "push");
  const old = c.tip();
  c.git("merge", "-q", "--squash", BRANCH);
  c.git("commit", "-q", "-m", "squashed");
  c.git("push", "-q", "origin", "main");
  const w = await c.decided("accept", "feature-beta");
  assert.equal(w.branch, `${BRANCH}-2`);
  assert.equal(c.tip(), old);
  c.gone();
});

test("after the pull request is merged into the base, the next decision fast-forwards the branch", async (t) => {
  const c = await clone(t, "taken", "push");
  c.git("merge", "-q", "--no-ff", "-m", "merged", BRANCH);
  c.git("push", "-q", "origin", "main");
  const w = await c.decided("accept", "feature-beta");
  assert.equal(w.branch, BRANCH);
  assert.deepEqual(c.parents(), [c.tip("origin/main")]);
  c.gone();
});
