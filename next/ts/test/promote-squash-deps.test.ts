// `judgePromotion`'s warning of a dependency whose own promotion the forge merged by a squash (convention-test-layers, layer
// 2): none while the merged head has all of it, and the warning again once it has a fix that head did not have, also one pushed
// from elsewhere that this clone's refs do not show. A dependency merged by its commits is promote-judge-queue.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { has, judged, lacks, PromoForge, promoteBase, queueDepend, rev, squashed } from "./promote-kit.ts";

const base = promoteBase("git");
const WARNING = "warning: T-3 depends on T-2";

test("a dependency its merged pull request brought to main whole is not mentioned", async (t) => {
  const dir = await base(t);
  const forge = new PromoForge();
  squashed().task("T-3", "three.txt", "work of T-3").land("T-3").apply(dir);
  queueDepend(dir, "T-3", ["T-2"], "needs two.txt");
  forge.mergedPr("T-2", rev(dir, "origin/task/T-2"));
  const { j, p } = await judged(dir, { id: "T-3", forge });
  assert.equal(j.kind, "ok");
  lacks(p.out(), WARNING);
});

// The fix reaches staging in a squash that carries more: nothing recognises it.
test("a dependency with a fix its merged promotion did not have is warned of", async (t) => {
  const dir = await base(t);
  const forge = new PromoForge();
  const fixed = { "two.txt": "first\nsecond\nfix\n" };
  squashed().task("T-3", "three.txt", "work of T-3").land("T-3").commit("task/T-2", "Fix after the test", fixed).commit("staging", "T-2 fix and more (#9)", { ...fixed, "more.txt": "more\n" }).apply(dir);
  queueDepend(dir, "T-3", ["T-2"], "needs two.txt");
  forge.mergedPr("T-2", rev(dir, "origin/task/T-2~1"));
  const { j, p } = await judged(dir, { id: "T-3", forge });
  assert.equal(j.kind, "ok");
  has(p.out(), WARNING);
});

test("a dependency with a fix pushed from elsewhere and not fetched here is warned of", async (t) => {
  const dir = await base(t);
  const forge = new PromoForge();
  squashed().task("T-3", "three.txt", "work of T-3").land("T-3").colleague("task/T-2", "hot.txt", "hot", "Fix from elsewhere").land("T-2", "task/T-2", "Land the fix").apply(dir);
  queueDepend(dir, "T-3", ["T-2"], "needs two.txt");
  // This clone still shows the branch as it was merged; origin has the fix.
  const known = rev(dir, "origin/task/T-2~1");
  git(dir, "update-ref", "refs/heads/task/T-2", known);
  git(dir, "update-ref", "refs/remotes/origin/task/T-2", known);
  forge.mergedPr("T-2", known);
  const { j, p } = await judged(dir, { id: "T-3", forge });
  assert.equal(j.kind, "ok");
  has(p.out(), WARNING);
});
