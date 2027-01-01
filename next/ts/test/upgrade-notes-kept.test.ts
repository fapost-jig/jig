// A run of `jig upgrade` that ends in Jig's tree without a commit still says its notes (core/install/upgrade.ts
// `finishTree`; convention-test-layers, layer 2): nothing to change, and an install that is not complete.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { FROM, LABEL, merging, upgradeRun } from "./upgrade-kit.ts";

test("a run with nothing to commit, and one whose install is not complete, say the notes", async (t) => {
  for (const rc of [0, 1]) {
    const { dir, gh } = merging(t, "pr");
    const r = upgradeRun(dir, { gh });
    r.u.effective();
    await r.u.treeBegin(LABEL, LABEL);
    r.u.selfCheck = async () => rc;
    await r.u.finishTree(FROM, LABEL, "1 placed");
    await r.u.closeTree();
    assert.equal(r.u.d.outcome, rc === 0 ? "nothing-to-do" : "incomplete");
    has(r.both(), ".ai/config.yaml does not mention");
  }
});
