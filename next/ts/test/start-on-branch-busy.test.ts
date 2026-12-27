// The two rows of a take that the design names beside its refusals: `--worktree` succeeding, and a checkout another live task
// holds refusing (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { currentTask } from "../src/core/task/current.ts";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("on-branch-busy");
const linkScene = { skip: process.platform === "win32" ? "makes symbolic links, which the Windows run is not held to" : false };

test("--worktree takes the branch in a worktree of its own, where the round is the current task", linkScene, async (t) => {
  const dir = repo(t);
  const root = path.join(path.dirname(dir), `${path.basename(dir)}.worktrees`);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await file(dir, "R-1");
  const out = (await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main", "--worktree"], quiet)).trim();
  assert.equal(git(out, "branch", "--show-current").trim(), "finish/x");
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
  assert.equal(stateGet(coreCtx(dir), "R-1", "branch"), "finish/x");
  assert.deepEqual(await currentTask(coreCtx(out)), { kind: "one", id: "R-1" });
});

test("a checkout another live task holds refuses the take before anything is written", async (t) => {
  const dir = repo(t);
  await file(dir, "R-2");
  await file(dir, "T-9");
  await taskStart(coreCtx(dir), ["T-9"], quiet);
  writeFile(dir, ".ai/runtime/working/T-9", "command: verify\n");
  await file(dir, "R-3");
  await assert.rejects(taskStart(coreCtx(dir), ["R-3", "--on-branch", "finish/x", "--base", "main"], quiet), /this checkout is in use: task T-9/);
  assert.equal(stateGet(coreCtx(dir), "R-3", "branch"), "");
  assert.equal(git(dir, "branch", "--show-current").trim(), "task/T-9");
});
