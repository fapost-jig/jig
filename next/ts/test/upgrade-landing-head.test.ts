// `jig upgrade --land` and what the checkout stands on (core/install/upgrade-land.ts `Land.stay`; convention-test-layers, layer 2): on a
// detached HEAD a base that is not here is made from origin's with its upstream and the checkout stays detached; a branch that already has
// the upgrade is told nothing to merge. The upgrade branch and its merge are made by hand (`landTiny`). Moved from upgrade-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { landRun, landTiny, read } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("on a detached HEAD a base that is not here is made from origin's, with its upstream, and the checkout stays detached", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", "--detach");
  const head = git(l.dir, "rev-parse", "HEAD");
  git(l.dir, "branch", "-q", "-D", "main");

  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  has(r.out, "this checkout stays on a detached HEAD");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(git(l.dir, "rev-parse", "--abbrev-ref", "main@{upstream}").trim(), "origin/main");
  assert.equal(git(l.dir, "rev-parse", "HEAD"), head);
  assert.throws(() => git(l.dir, "symbolic-ref", "-q", "HEAD"), "HEAD was attached to a branch");
});

test("from a branch that already has the upgrade, the landing says so and offers no next step", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  git(l.dir, "merge", "-q", "--ff-only", "origin/main");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  has(r.out, "this checkout stays on task/elsewhere");
  lacks(r.out, "next:");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(read(l.dir, ".ai/manifest").includes("9.9.9"), true);
});
