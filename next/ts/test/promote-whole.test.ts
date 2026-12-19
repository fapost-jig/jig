// `taskPromote` whole through a context of the kit (convention-test-layers, layer 2): the joins of the split promotion that no
// test of one part reaches — several tasks each promoted by its own run of the steps, and `--all` with nothing left (one task
// whose merge the steps hand to `git.promote_merge: auto` is promote-whole-auto.test.ts). The parts are tested on their own in promote-merge.test.ts
// (the merge, the loop), promote-judge-*.test.ts and promote-send*.test.ts. Moved from task-promote.test.ts and
// task-promote-several.test.ts (S14, S23).

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, land, mergeInto, PR7, promoteBase, promoteCall, rev, short, stateOf, taskBranch } from "./promote-kit.ts";

const base = promoteBase("workspace");

test("several ids: each task opens its own pull request, and the run tallies them", async (t) => {
  const dir = await base(t);
  taskBranch(dir, "T-2", "two.txt", "work of T-2");
  land(dir, "T-2");
  const tested = rev(dir, "origin/staging");
  const r = await promoteCall(dir, ["--commit", tested, "T-1", "T-2"]);
  assert.equal(r.refused, undefined, r.err);
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, "task promote: promoting T-1");
  has(r.out, "task promote: T-1: promoted");
  has(r.out, "task promote: T-2: promoted");
  has(r.out, `task promote: 2 promoted, 0 refused, 0 need a person (tested commit ${short(dir, tested)} of staging)`);
  assert.ok(r.forge.created("task/T-1"), r.forge.calls.join("\n"));
  assert.ok(r.forge.created("task/T-2"), r.forge.calls.join("\n"));
  has(stateOf(dir, "T-1"), `promote_url: ${PR7}`);
});

test("--all with nothing tested left is nothing to do, said once", async (t) => {
  const dir = await base(t);
  mergeInto(dir, "main", "task/T-1", "Merge T-1");
  const staging = rev(dir, "origin/staging");
  const r = await promoteCall(dir, ["--commit", staging, "--all"]);
  assert.equal(r.refused, undefined, r.err);
  assert.equal(r.answer?.rc, 0, r.out + r.err);
  has(r.out, `task promote: no task branch on origin is in the tested commit ${short(dir, staging)} of staging and not yet in main; nothing to promote`);
  assert.equal(r.forge.creates(), 0);
});
