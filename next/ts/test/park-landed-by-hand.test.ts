// A task taken back from parking whose fix a person landed by hand (fapost-jig/jig#1054): `jig task park <id>` ends the fix once
// git shows all of its work on origin's staging branch, nothing else ends it but a ship, and the refusal of `jig task start` names
// what it knows of the task that holds the checkout (adr-20261112-a-task-waiting-at-staging-is-parked-and-resuming-it-is-its-
// status). When it refuses: park-refused.test.ts. Through the core (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx } from "./kit.ts";
import { busy, fix, park, quiet, reason, refused, takenBack } from "./park-kit.ts";
import { Hist, has, head, lacks, stateOf } from "./promote-kit.ts";

for (const [name, history] of [
  ["a merge", () => fix().land("T-1", "task/T-1", "Merge the fix")],
  ["a squash", () => fix().commit("staging", "The fix of T-1 (#8)", { "fix.txt": "fixed\n" })],
  ["no new commit, the task taken back and nothing changed", () => new Hist()],
  ["a merge of the base alone", () => new Hist().commit("main", "main moves on", { "later.txt": "later\n" }).mergeIn("task/T-1", "main", "Bring main in")],
] as const) {
  test(`a fix landed by hand is parked again by \`jig task park\` and by nothing before it: ${name}`, async (t) => {
    const dir = await takenBack(t, history());
    assert.equal(await reason(dir), undefined, "the task parked itself");
    has(await park(dir), "T-1 waits at staging again");
    lacks(stateOf(dir, "T-1"), "park_resumed_at");
    assert.equal(await reason(dir), "signal");
    has(await refused(dir), "T-1 was not taken back from parking");
  });
}

test("a park frees the checkout the fix held, which the refusal of a start had named the way to", async (t) => {
  const dir = await takenBack(t);
  const said = await busy(dir);
  has(said, "this checkout is in use: task T-1");
  has(said, "T-1 is ready, taken back for a fix, all of its work on origin/staging as last fetched");
  has(said, "if its fix is done: jig task park T-1");
  has(said, "if nobody is working on it: jig task pause T-1");
  await park(dir);
  await taskStart(coreCtx(dir), ["T-2"], quiet);
  assert.equal(head(dir), "task/T-2");
});
