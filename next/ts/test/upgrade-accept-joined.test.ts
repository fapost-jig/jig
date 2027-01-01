// A branch as the commands of a diverged refusal leave it (upgrade-accept-parted.test.ts): a later run of Jig joined with a
// person's commit from origin is accepted and merged (core/install/upgrade-accept.ts; convention-test-layers, layer 2).
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { AGAIN, PLACED, cut } from "./upgrade-accept-kit.ts";
import { git } from "./kit.ts";

test("a later run of Jig joined with a person's commit is accepted and merged", async (t) => {
  const { dir, gh } = merging(t, "pr");
  cut().commit("theirs", "mine", { "mine.txt": "mine\n" }, { from: BRANCH }).commit(BRANCH, AGAIN, PLACED).mergeIn(BRANCH, "theirs", "Merge origin's").apply(dir);
  const { run, refusal } = await carry(dir, { gh, accept: git(dir, "rev-parse", BRANCH).trim() });
  assert.equal(refusal, undefined, refusal?.message);
  assert.equal(run.u.d.merged, true);
});
