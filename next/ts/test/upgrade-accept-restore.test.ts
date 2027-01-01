// A person's change of a Jig file that a later run of Jig came after, with --accept-commits (core/install/upgrade-accept.ts
// `alteredJigFiles`, upgrade.ts `alteredWords`; convention-test-layers, layer 2): the later run kept it, so it is no more
// Jig's than before the run, and the printed command that puts it back, run as printed on the upgrade's branch, ends merged.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { BUNDLE, reformatted } from "./upgrade-accept-kit.ts";
import { git } from "./kit.ts";

test("a change of a Jig file made before a later run of Jig is not merged, and the command the refusal names puts it back", async (t) => {
  const { dir, gh } = merging(t, "pr");
  reformatted().apply(dir);
  const first = git(dir, "rev-parse", `${BRANCH}~2`).trim();
  const { refusal } = await carry(dir, { gh, accept: git(dir, "rev-parse", BRANCH).trim() });
  assert.equal(refusal?.code, "branch-has-other-commits");
  const said = refusal?.message ?? "";
  has(said, `It changes Jig's own files, which cannot be accepted: ${BUNDLE}.`);
  lacks(said, "--accept-commits");
  assert.equal(gh.merges.length, 0);
  has(said, `\`git checkout ${first.slice(0, 12)} -- ${BUNDLE}\``);
  const words = (/`git (checkout [^`]+)`/.exec(said)?.[1] ?? "").split(" ");
  git(dir, "checkout", "-q", BRANCH);
  git(dir, ...words);
  git(dir, "commit", "-q", "--no-verify", "-m", "put the Jig file back");
  git(dir, "push", "-q", "origin", BRANCH);
  const done = await carry(dir, { gh, accept: git(dir, "rev-parse", BRANCH).trim() });
  assert.equal(done.refusal, undefined, done.refusal?.message);
  assert.equal(done.run.u.d.merged, true);
});
