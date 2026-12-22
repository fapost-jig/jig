// `jig task receipt --check`: a task in its own worktree is reviewed where its branch is.
// Through the core (convention-test-layers, layer 2); moved from task-receipt.test.ts. The behaviour rests on
// adr-20261003-receipt-pins-what-the-review-read (diff and context, not the tree) and adr-20260921-review-receipt-pins-what-was-reviewed.
// The files of `receipt-check-*` split one phase each so that each stays inside the time budget: a check costs about twenty git processes.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskNew } from "../src/core/task/new.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { makeProject, tmpDir } from "./helpers.ts";
import { append, check, commitConvention, commitGlobals, receiptKey, sign } from "./receipt-kit.ts";

const quiet = (): void => undefined;

test("a task in its own worktree is reviewed where its branch is: the filing checkout's changes are not its change", async (t) => {
  // A linked worktree is not copied (its pointers are absolute), so the project is built here: one level below its directory.
  const base = tmpDir(t);
  const dir = path.join(base, "repo");
  fs.mkdirSync(dir);
  makeProject(dir, "git.base_branch: main\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n.ai/config.local.yaml\n");
  writeFile(dir, "README.md", "# fixture\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "snapshot");
  commitGlobals(dir);
  commitConvention(dir);
  const c0 = coreCtx(dir);
  await taskNew(c0, ["T-1", "--class", "T2"], async () => "", quiet);
  await taskStart(c0, ["T-1", "--worktree"], quiet);
  const porcelain = git(dir, "worktree", "list", "--porcelain");
  const block = porcelain.split("\n\n").find((b) => b.includes("branch refs/heads/task/T-1")) ?? "";
  const wt = /^worktree (.*)$/m.exec(block)?.[1] as string;
  assert.ok(wt !== undefined && wt !== "", porcelain);
  // A commit of its own, so the worktree's HEAD differs from the filing checkout's.
  fs.writeFileSync(path.join(wt, "work.txt"), "the task work\n");
  git(wt, "add", "work.txt");
  git(wt, "commit", "-q", "-m", "task commit");
  assert.equal((await sign(dir)).code, 0);
  assert.equal(receiptKey(dir, "head"), git(wt, "rev-parse", "HEAD").trim());

  // A change in the filing checkout is not the task's change, and nor is an edit of the convention there.
  writeFile(dir, "unrelated.txt", "unrelated\n");
  append(dir, ".ai/knowledge/rule-work.md", "v2\n");
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
  // A change in the task's own worktree is.
  fs.writeFileSync(path.join(wt, "more.txt"), "task work\n");
  let c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(diff/);
  fs.rmSync(path.join(wt, "more.txt"));
  assert.equal((await check(dir)).out, "receipt: current");

  // Committed on the base and merged into the task's branch in its worktree, the convention is.
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "the base rewrites the convention");
  git(wt, "merge", "-q", "--no-edit", "main");
  c = await check(dir);
  assert.equal(c.code, 1);
  assert.match(c.out, /^receipt: stale \(context, reviewed/);
});
