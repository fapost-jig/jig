// What is a task's work on staging although it looks different, and what is not although it looks the same
// (convention-test-layers, layer 2; `stagingStates` and `judgePromotion` by content): a file whose other lines moved, a squash
// that brought a newer main along, a change made again after its revert. The plain squash and rebase are
// staging-states-squash.test.ts, a fix after the squash staging-states-fix.test.ts, what a squash still holds of a live task
// staging-unowned.test.ts. Moved from staging-content.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { countedOnStaging, Hist, has, judged, judgedRefusal, promoteBase, stateOnStaging } from "./promote-kit.ts";

const base = promoteBase("git");
const SECOND = { "two.txt": "first\nsecond\n" };

test("a squash into a file whose other lines moved is the task on staging", async (t) => {
  const dir = await base(t);
  const text = (top: string, last: string): string => `${top}${["a", "b", "c", "d", "e", "f", "g", "h"].join("\n")}\n${last}`;
  new Hist()
    .colleague("main", "long.txt", text("", "end"))
    .mergeIn("staging", "main", "Merge main")
    .colleague("staging", "long.txt", text("top\n", "end"))
    .task("T-2", "long.txt", text("", "new end"))
    .commit("staging", "T-2 (#2)", { "long.txt": `${text("top\n", "new end")}\n` })
    .apply(dir);
  assert.equal(await stateOnStaging(dir), "on");
});

test("a change made again after its revert is not on staging by its first landing", async (t) => {
  const dir = await base(t);
  new Hist()
    .task("T-2", "flag.txt", "on")
    .land("T-2")
    .mergeIn("main", "task/T-2", "Promote T-2")
    .commit("main", "Revert T-2", { "flag.txt": null })
    .mergeIn("staging", "main", "Merge main", { "flag.txt": null })
    .mergeIn("task/T-2", "main", "Merge main", { "flag.txt": null })
    .commit("task/T-2", "On again", { "flag.txt": "on\n" })
    .apply(dir);
  const r = await judgedRefusal(dir, { id: "T-2" });
  assert.equal(r.code, "not-on-staging");
  has(r.message, "none of its own commits is there");
});

// Staging takes main and moves on: what it had of the base when it took the squash is still looked from.
test("a squash that brings a newer main along is the task on staging", async (t) => {
  const dir = await base(t);
  const h = new Hist()
    .colleague("main", "hotfix.txt", "hotfix")
    .task("T-2", "two.txt", "first")
    .commit("task/T-2", "Second of T-2", SECOND)
    .commit("staging", "T-2 (#2)", { "hotfix.txt": "hotfix\n", ...SECOND })
    .mergeIn("staging", "main", "Merge main");
  for (let i = 0; i < 9; i++) h.colleague("staging", `more-${i}.txt`, "more");
  h.apply(dir);
  assert.deepEqual(await countedOnStaging(dir), []);
  assert.equal((await judged(dir, { id: "T-2" })).j.kind, "ok");
});

// What staging had of the base at the squash is neither the first of its bases nor the last.
test("a squash that brings a newer main along is the task on staging also when staging had taken main before", async (t) => {
  const dir = await base(t);
  new Hist()
    .colleague("staging", "own.txt", "own")
    .colleague("main", "early.txt", "early")
    .mergeIn("staging", "main", "Merge main")
    .colleague("main", "hotfix.txt", "hotfix")
    .task("T-2", "two.txt", "first")
    .commit("task/T-2", "Second of T-2", SECOND)
    .commit("staging", "T-2 (#2)", { "hotfix.txt": "hotfix\n", ...SECOND })
    .mergeIn("staging", "main", "Merge main again")
    .apply(dir);
  assert.equal(await stateOnStaging(dir), "on");
});
