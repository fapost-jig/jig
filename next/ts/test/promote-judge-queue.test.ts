// `judgePromotion`'s warning of a dependency of the queue that is on staging but not in the base (convention-test-layers, layer
// 2), and its silence when the dependency is in the base. The work a branch carries is promote-judge-deps.test.ts. Moved from
// task-promote.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Hist, has, judged, lacks, promoteBase, queueDepend } from "./promote-kit.ts";

const base = promoteBase("git");

test("a dependency of the queue that is still on staging is warned of", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").apply(dir);
  queueDepend(dir, "T-2", ["T-1"], "needs one.txt");
  const { j, p } = await judged(dir, { id: "T-2" });
  assert.equal(j.kind, "ok");
  has(p.out(), "task promote: warning: T-2 depends on T-1 (queue: needs one.txt), which is on staging but not in main; promote T-1 with this task or before it");
  assert.ok(j.kind === "ok" && j.warnings.includes("T-2 depends on T-1 (queue: needs one.txt)"), "the warning goes into the body's list");
});

test("a dependency that is in the base is not mentioned", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "work of T-2").land("T-2").mergeIn("main", "task/T-1", "Merge T-1").apply(dir);
  queueDepend(dir, "T-2", ["T-1"], "needs one.txt");
  const { j, p } = await judged(dir, { id: "T-2" });
  assert.equal(j.kind, "ok");
  lacks(p.out(), "warning");
  assert.equal(j.kind === "ok" ? j.warnings : "x", "");
});

