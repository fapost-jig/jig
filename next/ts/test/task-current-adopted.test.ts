// A round taken on the branch of an open pull request is the task `jig task current` answers there, whatever closed or finishing
// tasks sit on the same branch (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { currentTask } from "../src/core/task/current.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { addState, file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("current-adopted");

test("closed tasks of the epic on the branch do not compete with the round, and an archived round is not current", async (t) => {
  const dir = repo(t);
  // Two tasks of the epic left on the branch, closed.
  await file(dir, "E-1");
  addState(dir, "E-1", "branch: finish/x", "base_commit: " + git(dir, "rev-parse", "main").trim(), "status: archived");
  await file(dir, "E-2");
  addState(dir, "E-2", "branch: finish/x", "status: consolidated");
  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.deepEqual(await currentTask(coreCtx(dir)), { kind: "one", id: "R-1" });
  // The round is closed: nothing leads the branch any more.
  addState(dir, "R-1", "status: consolidated");
  assert.equal((await currentTask(coreCtx(dir))).kind, "none");
});

test("an adopted round wins over a live task of another kind on the same branch (a hand-edited state), never the other way", async (t) => {
  const dir = repo(t);
  await file(dir, "R-2");
  await taskStart(coreCtx(dir), ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet);
  await file(dir, "F-1");
  addState(dir, "F-1", "branch: finish/x", "base_commit: " + git(dir, "rev-parse", "main").trim(), "status: active");
  assert.deepEqual(await currentTask(coreCtx(dir)), { kind: "one", id: "R-2" });
});
