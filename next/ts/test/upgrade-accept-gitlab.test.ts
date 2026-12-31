// An accepted upgrade branch on GitLab (core/install/upgrade.ts `shipBranch`; convention-test-layers, layer 2): the merge
// request is merged only at the accepted commit. The forge is the fake `glab` of the kit.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BRANCH, branchOn, carry, merging, mergingGlab, personCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("on GitLab the merge request is merged at the accepted commit, and not at one that reached origin after it", async (t) => {
  for (const late of [false, true]) {
    const { dir, remote } = merging(t, "pr", "gitlab");
    const glab = mergingGlab(remote);
    branchOn(dir, BRANCH);
    const tip = personCommit(dir, BRANCH);
    if (late) glab.onCreate = () => void personCommit(dir, BRANCH, { where: "origin", message: "too late", files: { "late.txt": "late\n" } });
    const main = git(remote, "rev-parse", "main").trim();
    const { run, refusal } = await carry(dir, { rules: glab.forge.rules, accept: tip });
    assert.equal(refusal, undefined, refusal?.message);
    assert.equal(run.u.d.merged, !late);
    assert.equal(git(remote, "rev-parse", "main").trim(), late ? main : tip);
    assert.equal(glab.merges.length, late ? 0 : 1);
    if (!late) assert.ok((glab.merges[0] as string).includes(`--sha ${tip}`), glab.merges[0]);
  }
});
