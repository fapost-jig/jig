// A round whose own branch changes the git flow is still not merged into the staging branch the base branch names (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { configSet, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { commitConfig, round, shipAtMerge } from "./ship-adopted-kit.ts";

const staging = landBase("unshipped");

test("a round whose branch changes the flow is still not merged into the staging branch the base names", async (t) => {
  for (const [key, value] of [["git.flow", "direct"], ["git.staging_branch", "stage2"]] as const) {
    const dir = await staging(t);
    configSet(dir, key, value);
    commitConfig(dir);
    round(dir, "staging");
    const { r, merged } = await shipAtMerge(t, dir, "staging");
    assert.equal(r.rc, 0, r.all);
    has(r.out, "not merged: the pull request goes into the staging branch staging");
    assert.equal(merged, undefined);
  }
});
