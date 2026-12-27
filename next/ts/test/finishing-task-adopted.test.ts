// `finishingTask` names the task that finishes the epic on a branch, never a round taken on that branch afterwards
// (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { finishingTask } from "../src/core/spec/finish.ts";
import { git, coreCtx } from "./kit.ts";
import { addState, file, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("finishing-adopted");

test("the finishing task stays the finishing task when a round sits on its branch; a round alone finishes nothing", async (t) => {
  const dir = repo(t);
  const main = git(dir, "rev-parse", "main").trim();
  await file(dir, "R-1");
  addState(dir, "R-1", "branch: finish/x", `base_commit: ${main}`, "base_branch: main", "branch_adopted: 2026-12-26T00:00:00Z", "status: active");
  assert.equal(finishingTask(coreCtx(dir), "finish/x"), "");
  await file(dir, "F-1");
  addState(dir, "F-1", "branch: finish/x", `base_commit: ${main}`, "base_branch: main", "status: active");
  assert.equal(finishingTask(coreCtx(dir), "finish/x"), "F-1");
});
