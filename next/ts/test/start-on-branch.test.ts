// `jig task start <id> --on-branch <branch>`: a round of fixes on the branch of an open pull request is a task of its own
// (task review-round-on-open-pr). Through the core (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { branchDeletable } from "../src/core/housekeeping/branches.ts";
import { finishingTask } from "../src/core/spec/finish.ts";
import { touchedFiles } from "../src/core/git/read.ts";
import { adoptedFloor } from "../src/core/task/adopted.ts";
import { currentTask } from "../src/core/task/current.ts";
import { taskSet } from "../src/core/task/set.ts";
import { taskStart } from "../src/core/task/start.ts";
import { stateGet } from "../src/core/task/read.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { addState, file, quiet, roundRepo } from "./adopted-kit.ts";

const repo = roundRepo("on-branch");

test("a round takes the branch of the pull request: it is current there, its base is the pull request's, and task set cannot write the key", async (t) => {
  const dir = repo(t);
  await file(dir, "R-1");
  const said: string[] = [];
  const out = await taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], (s) => said.push(s));
  assert.equal(out, "finish/x\n");
  // Only a thread that names wrong behaviour is a finding; the rest is the round's scope.
  assert.match(said.join(""), /names wrong behaviour is a finding: jig task finding add R-1 --severity P0\|P1 .*--found-by pull-request; write the other threads in task\.md/);
  const c = coreCtx(dir);
  assert.equal(git(dir, "branch", "--show-current").trim(), "finish/x");
  assert.equal(stateGet(c, "R-1", "base_commit"), git(dir, "rev-parse", "finish/x").trim());
  assert.equal(stateGet(c, "R-1", "base_branch"), "main");
  assert.notEqual(stateGet(c, "R-1", "branch_adopted"), "");
  assert.deepEqual(await currentTask(c), { kind: "one", id: "R-1" });
  assert.equal(finishingTask(c, "finish/x"), "");
  // The round's own files start at the tip taken: epic.txt is not the round's.
  writeFile(dir, "fix.txt", "fix\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fix");
  const floor = await adoptedFloor(c, "R-1", dir);
  assert.equal(floor?.warning, undefined);
  assert.deepEqual(await touchedFiles(c, "main", floor?.commit), ["fix.txt"]);
  await assert.rejects(taskSet(c, ["R-1", "branch_adopted", "x"], quiet), /branch_adopted/);
  // A live round on the branch keeps housekeeping from deleting it, whatever the forge says.
  assert.equal(branchDeletable(c, "finish/x", () => new Set()), false);
});

test("a rewritten branch falls back to the merge base with a warning; the refusals leave nothing written", async (t) => {
  const dir = repo(t);
  await file(dir, "R-2");
  const c = coreCtx(dir);
  await taskStart(c, ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet);
  git(dir, "reset", "-q", "--hard", "main");
  writeFile(dir, "other.txt", "rewritten\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "rewritten");
  const floor = await adoptedFloor(c, "R-2", dir);
  assert.match(floor?.warning ?? "", /rewritten/);
  assert.equal(floor?.commit, git(dir, "rev-parse", "main").trim());

  // Another live task on the branch, a branch that does not exist, and one already merged are refused before anything is written.
  git(dir, "switch", "-q", "main");
  await file(dir, "R-3");
  await assert.rejects(taskStart(coreCtx(dir), ["R-3", "--on-branch", "finish/x"], quiet), /already led by task R-2/);
  await assert.rejects(taskStart(coreCtx(dir), ["R-3", "--on-branch", "nope"], quiet), /neither here nor on origin/);
  git(dir, "branch", "gone", "main");
  await assert.rejects(taskStart(coreCtx(dir), ["R-3", "--on-branch", "gone", "--base", "main"], quiet), /already in main/);
  assert.equal(stateGet(coreCtx(dir), "R-3", "branch"), "");
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
});

test("a branch checked out in another worktree is taken without moving any checkout, and --worktree refuses it", async (t) => {
  const dir = repo(t);
  const wt = `${dir}.wt-r4`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", wt, "finish/x");
  await file(dir, "R-4");
  await assert.rejects(taskStart(coreCtx(dir), ["R-4", "--on-branch", "finish/x", "--base", "main", "--worktree"], quiet), /checked out in/);
  assert.equal(stateGet(coreCtx(dir), "R-4", "branch"), "");
  const said: string[] = [];
  await taskStart(coreCtx(dir), ["R-4", "--on-branch", "finish/x", "--base", "main"], (s) => said.push(s));
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
  assert.equal(stateGet(coreCtx(dir), "R-4", "branch"), "finish/x");
  assert.ok(said.join("").includes(wt) || said.join("").includes("checked out in"), said.join(""));
});

test("a dirty checkout refuses the take before anything is written, and HEAD stays", async (t) => {
  const dir = repo(t);
  await file(dir, "R-5");
  writeFile(dir, "README.md", "# changed\n");
  await assert.rejects(taskStart(coreCtx(dir), ["R-5", "--on-branch", "finish/x", "--base", "main"], quiet), /uncommitted|dirty|changes/i);
  assert.equal(stateGet(coreCtx(dir), "R-5", "branch"), "");
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
});

test("a branch recorded when the task was filed is not another task's lead", async (t) => {
  const dir = repo(t);
  await file(dir, "R-6");
  addState(dir, "R-6", "branch: finish/x");
  await taskStart(coreCtx(dir), ["R-6", "--on-branch", "finish/x", "--base", "main"], quiet);
  assert.equal(stateGet(coreCtx(dir), "R-6", "base_commit"), git(dir, "rev-parse", "finish/x").trim());
});
