// A branch checked out in a worktree that does not see this task: the take links the task's workspace into it, so the round is the
// current task there, and a take that fails takes the link back and leaves the worktree (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { currentTask } from "../src/core/task/current.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { file, quiet, roundRepo, stateText } from "./adopted-kit.ts";

const repo = roundRepo("on-branch-elsewhere");
const linkScene = { skip: process.platform === "win32" ? "makes symbolic links, which the Windows run is not held to" : false };

test("the worktree that has the branch is given the task, and a failed take gives it nothing", linkScene, async (t) => {
  const dir = repo(t);
  const wt = `${dir}.wt-e`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", wt, "finish/x");

  await file(dir, "R-2");
  const before = stateText(dir, "R-2");
  fs.mkdirSync(path.join(dir, ".ai", "workspace", "tasks", "R-2", `state.tmp.${process.pid}`));
  await assert.rejects(taskStart(coreCtx(dir), ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet), (e: Error) => !e.message.startsWith("task start:"));
  assert.ok(fs.existsSync(wt), "the worktree stays");
  assert.ok(!fs.existsSync(path.join(wt, ".ai", "workspace", "tasks", "R-2")), "the link is taken back");
  assert.equal(stateText(dir, "R-2"), before);

  await file(dir, "R-1");
  await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.deepEqual(await currentTask(coreCtx(wt)), { kind: "one", id: "R-1" });
});
