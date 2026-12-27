// Whether a task is on the staging branch is told by content where ancestry does not answer (convention-test-layers, layer 2;
// adr-20261214-work-on-staging-is-told-by-content-where-ancestry-is-silent): a squash or a rebase merge into staging makes new
// commits. `stagingStates` and `parkedRead`, what `jig status` and `jig task list` say of it, `judgePromotion` of the same
// branch, and `stagingDrift`, which must not count the task's work as nobody's. Changes that only look the same are
// staging-states-again.test.ts; what the drift report counts after a promotion staging-unowned.test.ts. Moved from
// staging-content.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { parkedRead } from "../src/core/staging/parked.ts";
import { coreCtx, writeFile } from "./kit.ts";
import { countedOnStaging, Hist, has, judged, judgedRefusal, lacks, promoteBase, stateOnStaging } from "./promote-kit.ts";

const base = promoteBase("git");
const FIRST = { "two.txt": "first\n" };
const SECOND = { "two.txt": "first\nsecond\n" };
const FIXED = { "two.txt": "first\nsecond\nfix\n" };

/** In one second: that a fix is not on staging is told by what it changes, not by when. */
const task = (): Hist => new Hist().atOnce().task("T-2", "two.txt", "first").commit("task/T-2", "Second of T-2", SECOND);
const LANDINGS: { how: string; land: (h: Hist) => Hist }[] = [
  { how: "squash", land: (h) => h.commit("staging", "T-2 (#2)", SECOND) },
  { how: "rebase", land: (h) => h.colleague("staging", "before.txt", "staging moves on first").commit("staging", "Work of T-2", FIRST).commit("staging", "Second of T-2", SECOND) },
];

for (const { how, land } of LANDINGS) {
  test(`a ${how} merge of a task into staging is the task on staging`, async (t) => {
    const dir = await base(t);
    land(task()).colleague("staging", "other.txt", "staging moves on").apply(dir);
    writeFile(dir, ".ai/workspace/tasks/T-2/state", "id: T-2\nstatus: ready\nbranch: task/T-2\n");
    assert.equal(await stateOnStaging(dir), "on");
    assert.equal((await parkedRead(coreCtx(dir), ["T-2"])).get("T-2")?.reason, "signal");
    assert.deepEqual(await countedOnStaging(dir), []);
    assert.equal((await judged(dir, { id: "T-2" })).j.kind, "ok");
  });

  test(`a fix after a ${how} merge into staging leaves the task behind with only the fix`, async (t) => {
    const dir = await base(t);
    land(task()).colleague("staging", "other.txt", "staging moves on").commit("task/T-2", "Fix after the test", FIXED).apply(dir);
    assert.equal(await stateOnStaging(dir), "behind");
    const r = await judgedRefusal(dir, { id: "T-2" });
    assert.equal(r.code, "behind-staging");
    has(r.message, "has commit(s) of its own that the tested commit");
    has(r.message, "Fix after the test");
    lacks(r.message, "Second of T-2");
    lacks(r.message, "Work of T-2");
  });
}
