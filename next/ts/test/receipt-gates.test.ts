// The gates of `jig task set` that read the review receipt (status ready, the knowledge decision), through the core
// (convention-test-layers, layer 2). Moved from task-receipt.test.ts. The ship's own gates are receipt-gates-ship.test.ts.
// The behaviour rests on adr-20261004-a-route-stage-is-proven-by-its-record and
// adr-20261217-a-receipt-names-the-session-that-signed-it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY, append, baseMoves, receiptRepo, setTask, sign, stateValue } from "./receipt-kit.ts";

const plain = receiptRepo();
test("status ready refuses a stale receipt, naming what moved, and the state stays", async (t) => {
  const dir = await plain(t);
  assert.equal((await sign(dir)).code, 0);
  append(dir, "AGENTS.md", "# edited\n");
  const why = await setTask(dir, "status", "ready");
  assert.equal(
    why,
    `task set: review is stale: code changed since review on ${DAY} (diff; diff: the task's own change); re-review and run: jig task receipt T-1 --stage review`,
  );
  assert.equal(stateValue(dir, "status"), "active");
});

test("the knowledge decision re-checks the receipt: it went stale after the status was set", async (t) => {
  const dir = await plain(t);
  assert.equal((await sign(dir)).code, 0);
  assert.equal(await setTask(dir, "status", "ready"), "");
  append(dir, "AGENTS.md", "# edited again\n");
  assert.match(await setTask(dir, "knowledge_consolidated", "true"), /review is stale: code changed since review on/);
  assert.equal(stateValue(dir, "knowledge_consolidated"), "false");
});

test("a T4 task with no receipt cannot be set ready", async (t) => {
  const dir = await receiptRepo({ cls: "T4" })(t);
  assert.match(await setTask(dir, "status", "ready"), /task set: T4 needs a review receipt; run the independent review, then: jig task receipt T-1 --stage review/);
});

test("status ready says a receipt stale in context is the knowledge, not the code", async (t) => {
  const dir = await receiptRepo({ convention: true, reviewed: true })(t);
  baseMoves(dir, () => append(dir, ".ai/knowledge/rule-work.md", "v2\n"), "the base revises the convention");
  const why = await setTask(dir, "status", "ready");
  assert.match(why, /review is stale/);
  assert.match(why, /the knowledge the review relied on, not the code/);
  assert.equal(stateValue(dir, "status"), "active");
});
