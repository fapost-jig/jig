// The clean-branch rule inside a landing (convention-test-layers, layer 2), whole: `jig task land` judges the commit origin
// has of the task's branch, refuses a branch that took the staging branch after it was shipped, and merges nothing.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Stub } from "./forge-stub.ts";
import { landBase, landCall, rev } from "./land-kit.ts";
import { Hist, has } from "./promote-kit.ts";
import { git } from "./kit.ts";

const base = landBase("shipped");

test("a shipped branch that then merged staging is not landed", async (t) => {
  const dir = await base(t);
  new Hist("fixture").commit("staging", "staging: another task", { "staging.txt": "another task\n" }).apply(dir);
  git(dir, "merge", "-q", "--no-ff", "--no-edit", "refs/remotes/origin/staging");
  git(dir, "push", "-q", "origin", "task/T-1");
  const stub = new Stub(dir);
  stub.review = "APPROVED|APPROVED";
  stub.head = rev(dir, "HEAD");
  const r = await landCall(dir, ["T-1"], { stub });
  has(r.refused?.message ?? "", "task land: task/T-1 carries 1 commit(s) that main does not have, through a merge of staging into the branch");
  assert.equal(stub.mergeArgv, undefined);
});
