// Which commits on staging the drift report counts as the person's own that nothing holds, though main has something that
// looks like them (convention-test-layers, layer 2; `unownedOf` through `stagingDrift`, and `jig staging ack`, which must name
// the same): main has the file another way, had the change and lost it, or never had it. What is not counted, a promotion's work
// and a live task's, is staging-unowned.test.ts. Moved from staging-content.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ackSays, countedOnStaging, Hist, has, promoteBase } from "./promote-kit.ts";

const base = promoteBase("git");
const SECOND = { "two.txt": "first\nsecond\n" };
const task = (): Hist => new Hist().task("T-2", "two.txt", "first").commit("task/T-2", "Second of T-2", SECOND).drop("task/T-2");
/** T-2 landed on staging and promoted to main by a squash. */
const promoted = (): Hist => task().land("T-2").commit("main", "T-2 (#5)", SECOND);

test("a commit only staging has is counted, and the acknowledgement names the same", async (t) => {
  const dir = await base(t);
  promoted().commit("staging", "Staging only", { "staging-only.txt": "only here\n" }).mergeIn("staging", "main", "Merge main into staging").apply(dir);
  assert.deepEqual(await countedOnStaging(dir), ["Staging only"]);
  const said = await ackSays(dir);
  has(said, "  Staging only\n");
  has(said, "staging: 1 commit(s) of yours on staging would be acknowledged");
});

// Main came to what the commit left in note.txt, but never had the draft it found there.
test("a commit that touches a file main changed differently is counted, or a file as only staging had it", async (t) => {
  const dir = await base(t);
  new Hist()
    .colleague("main", "shared.txt", "main side")
    .commit("staging", "Staging changes shared.txt", { "shared.txt": "staging side\n" })
    .colleague("staging", "note.txt", "draft")
    .commit("staging", "Staging finishes note.txt", { "note.txt": "final\n" })
    .colleague("main", "note.txt", "final")
    .apply(dir);
  assert.deepEqual((await countedOnStaging(dir)).sort(), ["Staging changes shared.txt", "Staging finishes note.txt"]);
});

test("a commit that puts a file back to what main had earlier is counted", async (t) => {
  const dir = await base(t);
  new Hist()
    .colleague("main", "shared.txt", "v2")
    .colleague("main", "shared.txt", "v3")
    .colleague("staging", "shared.txt", "v2")
    .commit("staging", "Staging puts shared.txt back", { "shared.txt": "base\n" })
    .apply(dir);
  assert.deepEqual(await countedOnStaging(dir), ["Staging puts shared.txt back"]);
});

// All in one second: that main had the change before staging made it again is told by ancestry, not by the clock. Older work
// of the person, its branch gone, makes the report look further back than the revert.
test("a change made by hand on staging again after main reverted it is counted", async (t) => {
  const dir = await base(t);
  new Hist()
    .atOnce()
    .commit("feature/old", "Old work", { "old.txt": "old\n" }, { from: "main" })
    .drop("feature/old")
    .colleague("main", "flag.txt", "off")
    .colleague("main", "flag.txt", "on", "On")
    .colleague("main", "flag.txt", "off", "Revert on")
    .mergeIn("staging", "main", "Merge main")
    .commit("staging", "By hand: on again", { "flag.txt": "on\n" })
    .mergeIn("staging", "feature/old", "Merge old work")
    .apply(dir);
  assert.deepEqual((await countedOnStaging(dir)).sort(), ["By hand: on again", "Old work"]);
});

test("work made resolving a conflict with main is counted after the squash promotion", async (t) => {
  const dir = await base(t);
  const resolved = { "two.txt": "first and other\n" };
  const more = { "two.txt": "first and other, more\n" };
  promoted()
    .colleague("main", "two.txt", "other")
    .mergeIn("task/T-2", "main", "Merge main, resolved", resolved)
    .commit("task/T-2", "More on the resolution", more)
    .land("T-2", "task/T-2", "Land T-2 again", more)
    .apply(dir);
  assert.deepEqual(await countedOnStaging(dir), ["More on the resolution"]);
});

test("a change made on, off and on again is counted when main has it off", async (t) => {
  const dir = await base(t);
  const on = { "flag.txt": "on\n" };
  const off = { "flag.txt": "off\n" };
  new Hist()
    .colleague("main", "flag.txt", "off")
    .mergeIn("staging", "main", "Merge main")
    .task("T-2", "flag.txt", "on")
    .drop("task/T-2")
    .land("T-2", "task/T-2", "Land on", on)
    .commit("main", "T-2 on (#5)", on)
    .commit("task/T-2", "Off", off)
    .land("T-2", "task/T-2", "Land off", off)
    .commit("main", "T-2 off (#6)", off)
    .commit("task/T-2", "On again", on)
    .land("T-2", "task/T-2", "Land on again", on)
    .apply(dir);
  assert.ok((await countedOnStaging(dir)).includes("On again"));
});
