// A person's change of a Jig file that a later run of Jig came after, at agent.git merge, without the flag (core/install/upgrade-accept.ts
// `alteredJigFiles`; convention-test-layers, layer 2): the later run kept it, so it is no more Jig's than before the run.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2027-01-01.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, carry, merging } from "./upgrade-kit.ts";
import { BUNDLE, reformatted } from "./upgrade-accept-kit.ts";

test("a change of a Jig file made before a later run of Jig is not merged at agent.git merge, without the flag", async (t) => {
  const { dir, gh } = merging(t, "merge");
  reformatted().apply(dir);
  const { refusal } = await carry(dir, { gh });
  assert.equal(refusal?.code, "branch-has-other-commits");
  const said = refusal?.message ?? "";
  has(said, `It changes Jig's own files, which cannot be accepted: ${BUNDLE}.`);
  lacks(said, "--accept-commits");
  assert.equal(gh.merges.length, 0);
});
