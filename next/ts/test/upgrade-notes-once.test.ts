// The notes a run of `jig upgrade` ends with, when its try in Jig's tree ends in a fall-back (core/install/upgrade.ts
// `finishTree`; convention-test-layers, layer 2): they are the next try's to say, so a run says them once.

import assert from "node:assert/strict";
import { test } from "node:test";
import { lacks } from "./promote-kit.ts";
import { FROM, LABEL, merging, needsDependencies, touchTree, upgradeRun } from "./upgrade-kit.ts";

test("the try in Jig's tree that a pre-commit hook refuses says no note", async (t) => {
  const { dir, gh } = merging(t, "pr");
  needsDependencies(dir);
  const r = upgradeRun(dir, { gh });
  r.u.effective();
  await r.u.treeBegin(LABEL, LABEL);
  touchTree(r.u);
  await r.u.finishTree(FROM, LABEL, "1 placed");
  await r.u.closeTree();
  assert.equal(r.u.redo, true);
  lacks(r.both(), ".ai/config.yaml does not mention");
  lacks(r.both(), "Add to .gitignore");
});
