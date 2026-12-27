// What on staging the drift report does not count as the person's own that nothing holds (convention-test-layers, layer 2;
// `unownedOf` through `stagingDrift`, and `jig staging ack`, which must name the same): the work a squash or a rebase took to
// main is in the base by content, its branch gone, and a live task's squash is that task's. What stays counted is
// staging-unowned-kept.test.ts, the acknowledgement itself staging-ack.test.ts. Moved from staging-content.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git } from "./kit.ts";
import { ackSays, countedOnStaging, Hist, has, promoteBase, rev, stateOnStaging } from "./promote-kit.ts";

const base = promoteBase("git");
const FIRST = { "two.txt": "first\n" };
const SECOND = { "two.txt": "first\nsecond\n" };
const task = (): Hist => new Hist().task("T-2", "two.txt", "first").commit("task/T-2", "Second of T-2", SECOND).drop("task/T-2");
const toMain = { squash: (h: Hist): Hist => h.commit("main", "T-2 (#5)", SECOND), rebase: (h: Hist): Hist => h.colleague("main", "main-moves.txt", "main moves on").commit("main", "Work of T-2", FIRST).commit("main", "Second of T-2", SECOND) };

for (const how of ["squash", "rebase"] as const) {
  test(`nothing of a task its ${how} promotion took to main is counted, main merged back into staging or not`, async (t) => {
    const dir = await base(t);
    toMain[how](task().land("T-2")).mergeIn("staging", "main", "Merge main into staging").apply(dir);
    assert.deepEqual(await countedOnStaging(dir), []);
    if (how === "squash") has(await ackSays(dir), "staging: nothing of yours on staging to acknowledge");
    git(dir, "update-ref", "refs/remotes/origin/staging", rev(dir, "origin/staging~1"));
    assert.deepEqual(await countedOnStaging(dir), []);
  });
}

test("nothing of a one-commit task its squash promotion took to main is counted", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "only").drop("task/T-2").land("T-2").commit("main", "T-2 (#5)", { "two.txt": "only\n" }).mergeIn("staging", "main", "Merge main into staging").apply(dir);
  assert.deepEqual(await countedOnStaging(dir), []);
});

test("nothing of a task squashed into staging and rebased into main is counted", async (t) => {
  const dir = await base(t);
  toMain.rebase(task().commit("staging", "T-2 (#2)", SECOND)).mergeIn("staging", "main", "Merge main into staging").apply(dir);
  assert.deepEqual(await countedOnStaging(dir), []);
});

test("a task squashed into staging and then landed by a merge still holds its squash", async (t) => {
  const dir = await base(t);
  new Hist().task("T-2", "two.txt", "first").commit("task/T-2", "Second of T-2", SECOND).commit("staging", "T-2 (#2)", SECOND).commit("task/T-2", "Fix of T-2", { "hot.txt": "hot\n" }).land("T-2").apply(dir);
  assert.equal(await stateOnStaging(dir), "on");
  assert.deepEqual(await countedOnStaging(dir), []);
});
