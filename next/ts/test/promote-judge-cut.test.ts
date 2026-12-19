// `judgePromotion` of a branch where it was cut from (convention-test-layers, layer 2): a task cut from staging, a dependency
// merged into the task that was cut from staging, and one cut from a feature branch. Each carries work that is not the task's
// own and is refused, the branch named. Moved from task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, judgedRefusal, promoteBase, short } from "./promote-kit.ts";

const base = promoteBase("git");

test("a task cut from staging is refused", async (t) => {
  const dir = await base(t);
  new Hist().task("T-3", "three.txt", "work of T-3", "staging").land("T-3").apply(dir);
  const r = await judgedRefusal(dir, { id: "T-3" });
  assert.equal(r.code, "carries-staging");
  has(r.message, "task/T-3 is cut from staging (");
  assert.equal(r.p.forge.createArgv, undefined);
});

test("a dependency cut from staging is refused, and the merge that carries it named", async (t) => {
  const dir = await base(t);
  new Hist().task("T-4", "four.txt", "work of T-4", "staging").land("T-4").mergeIn("task/T-1", "task/T-4", "Merge task/T-4 into task/T-1").land("T-1").apply(dir);
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "carries-staging");
  has(r.message, "task/T-4 is cut from staging (");
  has(r.message, `a merge of task/T-4 into task/T-1 (${short(dir, "task/T-1")}), which carries the above`);
  assert.equal(r.p.forge.createArgv, undefined);
});

test("a dependency cut from a feature branch is refused", async (t) => {
  const dir = await base(t);
  new Hist()
    .commit("feature/x", "Feature work", { "f.txt": "f\n" }, { from: "main" })
    .mergeIn("staging", "feature/x", "Land feature/x")
    .task("T-4", "four.txt", "work of T-4", "feature/x")
    .land("T-4")
    .mergeIn("task/T-1", "task/T-4", "Merge task/T-4 into task/T-1")
    .land("T-1")
    .apply(dir);
  const r = await judgedRefusal(dir);
  assert.equal(r.code, "carries-staging");
  has(r.message, "task/T-4 is cut from feature/x");
  has(r.message, "which carries the above");
  assert.equal(r.p.forge.createArgv, undefined);
});
