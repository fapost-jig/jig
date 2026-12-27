// The task that finishes an epic, judged against what was tested (convention-test-layers, layer 2;
// adr-20261214-an-epic-reaches-the-base-branch-through-staging-as-one-finishing-task): a fix in it or in the epic after the
// test keeps it back until staging has it, and without the epics as origin has them nothing is judged. `judgePromotion`,
// `branchIds`, `taskPromote`. Staging merged on the way and a release epic are epic-staging-carries.test.ts, the other tasks
// epic-staging-ids.test.ts. Moved from epic-through-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { landedEpic } from "./epic-kit.ts";
import { allIds, gitFailsOn, has, Hist, judged, judgedRefusal, lacks, promoteBase, promoteCall, rev } from "./promote-kit.ts";

const base = promoteBase("git");

test("a fix made in the finishing task after the test is tested before it is promoted", async (t) => {
  const dir = await base(t);
  landedEpic().commit("task/FIN", "Fix what the test found", { "T-2.txt": "fixed\n" }).land("FIN", "task/FIN", "Land FIN again", { "T-2.txt": "fixed\n" }).apply(dir);
  const before = await judgedRefusal(dir, { id: "FIN", commit: rev(dir, "origin/staging~1") });
  assert.equal(before.code, "behind-staging");
  has(before.message, "Fix what the test found");
  const { j, p } = await judged(dir, { id: "FIN" });
  assert.equal(j.kind, "ok");
  assert.deepEqual(j.kind === "ok" ? j.epics.map((e) => `${e.name} ${e.how}`) : [], ["epic/x finishes"]);
  lacks(p.out(), "warning");
});

test("a fix merged into the epic after the test keeps the finishing task back until staging has it", async (t) => {
  const dir = await base(t);
  landedEpic().colleague("epic/x", "late.txt", "late fix").apply(dir);
  const r = await judgedRefusal(dir, { id: "FIN" });
  assert.equal(r.code, "behind-staging");
  has(r.message, "task/FIN finishes epic/x, which has commits it does not have. Merge origin/epic/x into it");
  const { ids, p } = await allIds(dir);
  assert.deepEqual(ids, []);
  has(p.out(), "skipped FIN: task/FIN finishes epic/x, which has commits it does not have");

  new Hist()
    .exists("epic/x")
    .exists("task/FIN")
    .mergeIn("task/FIN", "epic/x", "Merge the epic", { "late.txt": "late fix\n" })
    .land("FIN", "task/FIN", "Land FIN again", { "late.txt": "late fix\n" })
    .apply(dir);
  assert.equal((await judged(dir, { id: "FIN" })).j.kind, "ok");
});

test("a promotion that cannot fetch the epics is refused", async (t) => {
  const dir = await base(t);
  landedEpic().apply(dir);
  const r = await promoteCall(dir, ["FIN"], { wrapExec: (inner) => (cmd, args, opts) => (args.some((a) => a.includes("epic/*")) ? gitFailsOn("fetch")(inner)(cmd, args, opts) : inner(cmd, args, opts)) });
  assert.equal(r.refused?.code, "failed");
  has(r.refused?.message ?? "", "could not fetch the epic branches from origin, so whether FIN belongs to one cannot be told");
  assert.equal(r.forge.creates(), 0);
});
