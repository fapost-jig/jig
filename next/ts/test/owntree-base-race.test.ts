// A person makes or moves `knowledge/decisions` here while a knowledge decision takes origin's base in: the decision refuses and the
// branch stays where the person put it (`takeInBase` of core/owntree/owntree.ts; convention-test-layers, layer 2). Which commit an
// undisturbed decision goes on is owntree-base-branch.test.ts and owntree-base-cut.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, clone } from "./owntree-base-kit.ts";
import type { Clone } from "./owntree-base-kit.ts";

/** Runs `act` once, right before the first git call that has all of `words`. */
function before(c: Clone, words: readonly string[], act: () => void): void {
  let done = false;
  c.wrapExec = (inner) => (cmd, args, o) => {
    if (!done && cmd === "git" && words.every((w) => args.includes(w))) {
      done = true;
      act();
    }
    return inner(cmd, args, o);
  };
}

test("a branch made here while the decision was cutting it from origin's is left alone", async (t) => {
  const c = await clone(t, "moved", "push");
  c.git("branch", "-q", "-D", BRANCH);
  before(c, ["switch", "-c", BRANCH], () => c.git("branch", BRANCH, "main"));
  const r = await c.decide("reject", "feature-gamma");
  assert.equal(r.code, "failed");
  assert.match(r.message, /could not cut knowledge\/decisions: .*already exists/);
  assert.equal(c.tip(), c.tip("main"));
  c.gone();
});

test("a branch moved here while the decision was bringing it to origin's tip is left where it was moved", async (t) => {
  const c = await clone(t, "moved", "push");
  c.git("branch", "-f", BRANCH, `${BRANCH}~1`);
  before(c, ["update-ref", "HEAD"], () => c.git("update-ref", `refs/heads/${BRANCH}`, "main"));
  const r = await c.decide("reject", "feature-gamma");
  assert.equal(r.code, "failed");
  assert.match(r.message, /could not move knowledge\/decisions to [0-9a-f]{40}$/);
  assert.equal(c.tip(), c.tip("main"));
  c.gone();
});
