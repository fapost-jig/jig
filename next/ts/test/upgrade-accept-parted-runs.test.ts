// Tips of an upgrade's branch that parted with a later run of Jig on each side (core/install/upgrade.ts `refuseCommits`;
// convention-test-layers, layer 2): the two cannot be joined, the reason names the side, and no command.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { AGAIN, BUNDLE, cut } from "./upgrade-accept-kit.ts";
import { git } from "./kit.ts";

test("two later runs of Jig that hold a Jig file differently are told by the side they are on, with no command", async (t) => {
  const { dir, gh } = merging(t, "pr");
  cut().commit("theirs", AGAIN, { [BUNDLE]: "jig three\n" }, { from: BRANCH }).commit(BRANCH, AGAIN, { [BUNDLE]: "jig two\n" }).unpushed(BRANCH).apply(dir);
  git(dir, "push", "-q", "origin", `theirs:refs/heads/${BRANCH}`);
  const theirs = git(dir, "rev-parse", "theirs").trim();
  const { refusal } = await carry(dir, { gh });
  const said = refusal?.message ?? "";
  has(said, `Jig's commit ${theirs.slice(0, 12)} "${AGAIN}" is only on origin and holds ${BUNDLE} otherwise, so the two cannot be joined`);
  lacks(said, "git pull");
  lacks(said, "git checkout");
  assert.equal(gh.merges.length, 0);
});
