// `judgePromotion`'s warnings of the other tasks' work a branch carries (convention-test-layers, layer 2): a clean task branch
// merged into it, one it was cut from, a chain of them. A warning is said and goes on into the pull request's body; a branch
// that carries more is refused (promote-judge-merged.test.ts, promote-judge-cut.test.ts). The dependencies of the queue are
// promote-judge-queue.test.ts. Moved from task-promote-several.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, judged, promoteBase, short } from "./promote-kit.ts";

const base = promoteBase("git");

// A merged branch of another task (decided by the person, 2026-11-11).
test("a clean task branch merged into the task is taken with a warning", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").mergeIn("task/T-1", "task/T-2", "Merge task/T-2 into task/T-1").land("T-1").apply(dir);
  const m = short(dir, "task/T-1");
  const { j, p } = await judged(dir);
  assert.equal(j.kind, "ok");
  const line = `T-1 carries task/T-2 (merged at ${m}); it reaches main with this task`;
  has(p.out(), `task promote: warning: ${line}`);
  assert.ok(j.kind === "ok" && j.warnings.includes(line), "the warning goes into the pull request's body");
});

// A task branch cut straight from another task's branch, with no merge: that task's work reaches main with it, and is named.
test("a task branch cut from another task's branch names it", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "two", "task/T-1").land("T-2").apply(dir);
  const m = short(dir, "task/T-1");
  const { j, p } = await judged(dir, { id: "T-2" });
  assert.equal(j.kind, "ok");
  has(p.out(), `task promote: warning: T-2 carries task/T-1 (cut from it at ${m}); it reaches main with this task`);
  assert.ok(j.kind === "ok" && j.warnings.includes(`T-2 carries task/T-1 (cut from it at ${m})`));
});

// A dependency cut from another task's branch: both tasks are named.
test("every task in a chain of dependencies is named", async (t) => {
  const dir = await base(t);
  new Hist().task("T-6", "six.txt", "work of T-6").land("T-6").task("T-7", "seven.txt", "work of T-7", "task/T-6").land("T-7").mergeIn("task/T-1", "task/T-7", "Merge task/T-7 into task/T-1").land("T-1").apply(dir);
  const m = short(dir, "task/T-1");
  const { j, p } = await judged(dir);
  assert.equal(j.kind, "ok");
  has(p.out(), `task promote: warning: T-1 carries task/T-7 (merged at ${m}); it reaches main with this task`);
  has(p.out(), `task promote: warning: T-1 carries task/T-6 (merged at ${m}); it reaches main with this task`);
  assert.ok(j.kind === "ok" && j.warnings.includes("T-1 carries task/T-6"));
});
