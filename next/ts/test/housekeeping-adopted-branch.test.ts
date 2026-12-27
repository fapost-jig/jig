// The branch a live round took is never deleted by housekeeping or a ship, whatever the forge says; it goes back to the
// ordinary rules once the round is closed (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { branchDeletable } from "../src/core/housekeeping/branches.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx } from "./kit.ts";
import { addState, file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("housekeeping-adopted");
const none = (): Set<string> => new Set();

test("a live round keeps finish/x, a paused one too; a closed or abandoned one lets the ordinary rule decide", async (t) => {
  const dir = repo(t);
  // Without a round, finish/* is a Jig branch and may go.
  assert.equal(branchDeletable(coreCtx(dir), "finish/x", none), true);
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.equal(branchDeletable(coreCtx(dir), "finish/x", none), false);
  addState(dir, "R-1", "status: ready");
  assert.equal(branchDeletable(coreCtx(dir), "finish/x", none), false);
  addState(dir, "R-1", "paused: true"); // pause is a field: the status still says ready
  assert.equal(branchDeletable(coreCtx(dir), "finish/x", none), false);
  addState(dir, "R-1", "status: consolidated");
  assert.equal(branchDeletable(coreCtx(dir), "finish/x", none), true);
  addState(dir, "R-1", "status: abandoned");
  assert.equal(branchDeletable(coreCtx(dir), "finish/x", none), true);
});
