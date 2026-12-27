// The tasks an open or a finished epic does not hold back (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): an ordinary task the epic merged as a
// dependency goes to main by its name, and an epic that a squash brought to main is no longer asked about. `judgePromotion` as
// a CI runner runs it, with no workspace; a forge that does not answer (`silent`) shows whether it was asked. The epic's own
// tasks are epic-staging-ids.test.ts. Moved from epic-through-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { builtEpic, landedEpic, roadmapPath, workspace } from "./epic-kit.ts";
import { has, Hist, judged, judgedRefusal, PromoForge, promoteBase } from "./promote-kit.ts";

const base = promoteBase("git");

function silent(): PromoForge {
  const f = new PromoForge();
  f.mergedFail = true;
  return f;
}

test("a task merged into the epic as a dependency is promoted by its name, unless the forge cannot say whose it is", async (t) => {
  const dir = await base(t);
  builtEpic().task("T-5", "five.txt", "work of T-5").land("T-5").mergeIn("epic/x", "task/T-5", "Merge T-5 into the epic").apply(dir);
  assert.equal((await judged(dir, { id: "T-5" })).j.kind, "ok");

  const r = await judgedRefusal(dir, { id: "T-5", forge: silent() });
  assert.equal(r.code, "forge-unavailable");
  has(r.message, "the forge could not say whether task/T-5 belongs to it");

  // Its own checkout records its base, and asks nobody.
  workspace(dir, "T-5", { base_branch: "main" });
  assert.equal((await judged(dir, { id: "T-5", haveWs: true, forge: silent() })).j.kind, "ok");
});

// Its spec is gone from main, though its branch still has commits main has not.
test("an epic that a squash brought to main holds nobody back, nor a task merged into it too late", async (t) => {
  const dir = await base(t);
  landedEpic()
    .commit("main", "Epic x (#20)", { [roadmapPath()]: null, "T-2.txt": "work of T-2\n", "T-3.txt": "work of T-3\n" })
    .task("T-5", "five.txt", "work of T-5")
    .land("T-5")
    .apply(dir);
  assert.equal((await judged(dir, { id: "T-5", forge: silent() })).j.kind, "ok");
  new Hist().exists("epic/x").exists("task/T-5").mergeIn("epic/x", "task/T-5", "Merge T-5 too late").apply(dir);
  assert.equal((await judged(dir, { id: "T-5", forge: silent() })).j.kind, "ok");
});
