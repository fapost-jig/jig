// What `jig task start --on-branch` refuses or warns of before it writes: a running verify, the staging branch, and a spec's epic
// that does not choose the base (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { addState, file, quiet, roundRepo, stateText } from "./adopted-kit.ts";

const repo = roundRepo("on-branch-refusals");
const staging = roundRepo("on-branch-staging", "git.base_branch: main\ngit.flow: staging\ngit.staging_branch: staging\n");

const verifying = (dir: string): void => writeFile(dir, ".ai/runtime/verify/busy/run", `checkout: ${dir}\npid: ${process.ppid}\nttl: 1800\n`);

test("a running verify refuses a take that would move HEAD, with and without a branch per task", async (t) => {
  for (const config of ["git.base_branch: main\n", "git.base_branch: main\ngit.branch_per_task: false\n"]) {
    const dir = repo(t);
    writeFile(dir, ".ai/config.yaml", config);
    git(dir, "commit", "-q", "--allow-empty", "-a", "-m", "config");
    await file(dir, "R-1");
    const before = stateText(dir, "R-1");
    verifying(dir);
    await assert.rejects(taskStart(coreCtx(dir), ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet), /jig verify.*running/);
    assert.equal(git(dir, "branch", "--show-current").trim(), "main");
    assert.equal(stateText(dir, "R-1"), before);
  }
});

test("an epic branch is not taken", async (t) => {
  const dir = repo(t);
  git(dir, "branch", "-q", "epic/x", "finish/x");
  await file(dir, "R-4");
  await assert.rejects(taskStart(coreCtx(dir), ["R-4", "--on-branch", "epic/x", "--base", "main"], quiet), /epic branch/);
  assert.equal(stateGet(coreCtx(dir), "R-4", "branch"), "");
});

test("the staging branch is not taken", async (t) => {
  const dir = staging(t);
  git(dir, "branch", "-q", "staging", "finish/x");
  await file(dir, "R-2");
  await assert.rejects(taskStart(coreCtx(dir), ["R-2", "--on-branch", "staging", "--base", "main"], quiet), /staging branch/);
  assert.equal(stateGet(coreCtx(dir), "R-2", "branch"), "");
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
});

test("an open epic of the task's spec does not choose the base, and --base needs --on-branch", async (t) => {
  const dir = repo(t);
  writeFile(dir, ".ai/specs/x/roadmap.md", "# Roadmap\n\nEpic: epic/x\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "spec");
  await file(dir, "R-3");
  writeFile(dir, ".ai/workspace/tasks/R-3/task.md", "# R-3\n\n## Goal\n\nFix.\n\nSpec: .ai/specs/x/\n");
  await assert.rejects(taskStart(coreCtx(dir), ["R-3", "--base", "main"], quiet), /needs --on-branch/);
  const said: string[] = [];
  await taskStart(coreCtx(dir), ["R-3", "--on-branch", "finish/x", "--base", "main"], (s) => said.push(s));
  assert.equal(stateGet(coreCtx(dir), "R-3", "base_branch"), "main");
  assert.match(said.join(""), /the spec does not choose it/);
  addState(dir, "R-3", "status: consolidated");
});
