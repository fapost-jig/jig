// `judgePromotion` of a branch that carries other work after the test (convention-test-layers, layer 2): a task branch of
// another task merged into it that was not in the tested commit, one that carries staging, a feature branch, a merge of a
// dependency made after the test, and one that was never pushed. The warnings of a clean dependency are
// promote-judge-deps.test.ts; a branch cut from staging or a feature branch is promote-judge-cut.test.ts. Moved from
// task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, judgedRefusal, promoteBase, rev, short } from "./promote-kit.ts";

const base = promoteBase("git");

// Its commits go to main with the task, so each must be in the tested commit.
test("a merged task branch is judged as the task's own commits", async (t) => {
  const dir = await base(t);
  const tested = rev(dir, "origin/staging");
  new Hist().task("T-2", "two.txt", "work of T-2").mergeIn("task/T-1", "task/T-2", "Merge task/T-2 into task/T-1").land("T-1").apply(dir);
  const r = await judgedRefusal(dir, { commit: tested });
  assert.equal(r.code, "behind-staging");
  has(r.message, "has commit(s) of its own that the tested commit");
  has(r.message, "Work of T-2");
  assert.equal(r.p.forge.createArgv, undefined);
});

test("a merged task branch that carries staging is refused, and the chain is named", async (t) => {
  const dir = await base(t);
  new Hist()
    .task("T-3", "three.txt", "work of T-3")
    .land("T-3")
    .task("T-2", "two.txt", "work of T-2")
    .mergeIn("task/T-2", "staging", "Merge staging into task/T-2")
    .land("T-2")
    .mergeIn("task/T-1", "task/T-2", "Merge task/T-2 into task/T-1")
    .land("T-1")
    .apply(dir);
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "carries-staging");
  has(r.message, "a merge of staging into task/T-2");
  has(r.message, `a merge of task/T-2 into task/T-1 (${short(dir, "task/T-1")}), which carries the above`);
  assert.equal(r.p.forge.createArgv, undefined);
});

test("a merged feature branch is refused", async (t) => {
  const dir = await base(t);
  new Hist()
    .commit("feature/x", "Feature work", { "f.txt": "f\n" }, { from: "main" })
    .mergeIn("staging", "feature/x", "Land feature/x")
    .mergeIn("task/T-1", "feature/x", "Merge feature/x into task/T-1")
    .land("T-1")
    .apply(dir);
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "carries-staging");
  has(r.message, `a merge of feature/x into task/T-1 (${short(dir, "task/T-1")})`);
  assert.equal(r.p.forge.createArgv, undefined);
});

// A merge of a clean dependency made after the tested commit is the task's own work: whatever the merge itself changed was
// never tested.
test("a dependency merge made after the test, with a change of its own, is refused as unpushed work", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").mergeIn("task/T-1", "task/T-2", "Merge task/T-2 into task/T-1", { "evil.txt": "evil\n" }).unpushed("task/T-1").apply(dir);
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "behind-staging");
  has(r.message, "has commit(s) of its own that the tested commit");
  has(r.message, "Merge task/T-2 into task/T-1 (not pushed)");
  assert.equal(r.p.forge.createArgv, undefined);
});

test("a plain dependency merge made after the test is refused", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").mergeIn("task/T-1", "task/T-2", "Merge task/T-2 into task/T-1").apply(dir);
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "behind-staging");
  has(r.message, "Merge task/T-2 into task/T-1");
  assert.equal(r.p.forge.createArgv, undefined);
});
