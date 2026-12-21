// `taskPromote` whole through a context of the kit (convention-test-layers, layer 2): one task whose merge the split steps hand
// to `git.promote_merge: auto`, with the tip the judgement chose and the setting as read — a join no test of one part reaches.
// The merge itself is promote-merge.test.ts; several tasks whole are promote-whole.test.ts. Moved from task-promote.test.ts
// (P10, P27).

import assert from "node:assert/strict";
import { test } from "node:test";
import { configSet, has, localSet, PR7, PromoForge, promoteBase, promoteCall, rev } from "./promote-kit.ts";

const base = promoteBase("workspace");

test("auto at agent.git merge: the steps hand the merge the promoted tip", async (t) => {
  const dir = await base(t);
  configSet(dir, "git.promote_merge", "auto");
  localSet(dir, "agent.git", "merge");
  const forge = new PromoForge();
  forge.prHead = rev(dir, "origin/task/T-1");
  const r = await promoteCall(dir, ["T-1"], { forge });
  assert.equal(r.refused, undefined, r.err);
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, `auto-merge on ${PR7}: it merges with a merge commit once main's required checks pass`);
  assert.deepEqual(forge.mergeLog, [`${PR7} --auto --merge --match-head-commit ${rev(dir, "origin/task/T-1")}`]);
});
