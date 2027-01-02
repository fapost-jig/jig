// What a landing changes on a GitLab merge request before it merges it (convention-test-layers, layer 2): a merge request
// that would delete the task's branch, or be squashed, is set right by one PUT, since `jig task promote` needs the branch
// and the commits' ancestry. GitLab obeys the merge request itself here, not the flags of `mr merge`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { MR, SENDS, configSet, facts, landBase, landRun, shippedHead } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("shipped");

async function land(dir: string, stub: Stub): Promise<{ out: string; outcome: string; code: string }> {
  const r = landRun(dir, { stub });
  const l = r.landing({});
  r.forge.shipSends = SENDS;
  await l.send("task land", "T-1", facts({ pr: MR }), shippedHead(dir));
  return { out: r.out(), outcome: l.outcome, code: l.code };
}

test("a merge request that would remove the branch or squash is set right before the merge, once", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.glabRemoveBranch = true;
  stub.glabSquash = true;
  // A merge that fails after the settings were changed leaves them changed, and the next run changes nothing again.
  stub.glabMergeRc = 1;
  assert.equal((await land(dir, stub)).code, "forge-refused");
  stub.glabMergeRc = 0;
  assert.equal((await land(dir, stub)).outcome, "landed");
  assert.deepEqual(stub.glabPuts, ["remove_source_branch=false squash=false"]);
  assert.equal(stub.glabBranchGone, false, "promote needs the task's branch on origin");
  assert.equal(stub.glabSquashed, false, "the landing keeps the ancestry");
});

test("a setting the forge will not change stops the landing, and nothing is merged", async (t) => {
  const dir = await base(t);
  configSet(dir, "forge", "gitlab");
  const stub = new Stub(dir);
  stub.glabSquash = true;
  stub.glabPutRc = 1;
  const x = await land(dir, stub);
  has(x.out, "403 Forbidden.");
  assert.equal(x.code, "forge-refused");
  assert.equal(stub.glabMergeArgv, undefined);
});
