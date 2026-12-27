// The base `jig task start <id> --on-branch` takes with no `--base`: the pull request's, from the local forge cache, else the
// base branch, said (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeCacheNote } from "../src/core/staging/forgecache.ts";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { file, hasBranch, originRepo } from "./adopted-kit.ts";

const repo = originRepo("on-branch-origin");

test("with no --base the pull request's base comes from the forge cache and is recorded; with neither it is assumed and said", async (t) => {
  const dir = repo(t);
  git(dir, "branch", "-q", "release", "main");
  git(dir, "push", "-q", "origin", "release");
  await file(dir, "R-7");
  await forgeCacheNote(coreCtx(dir), { state: "open", head: "finish/x", base: "release", url: "https://github.com/example/example/pull/7" });
  const said: string[] = [];
  await taskStart(coreCtx(dir), ["R-7", "--on-branch", "finish/x"], (s) => said.push(s));
  assert.equal(stateGet(coreCtx(dir), "R-7", "base_branch"), "release");
  assert.equal(stateGet(coreCtx(dir), "R-7", "pr_into"), "release");
  assert.ok(!said.join("").includes("assum"), said.join(""));

  const bare = repo(t);
  await file(bare, "R-8");
  const heard: string[] = [];
  await taskStart(coreCtx(bare), ["R-8", "--on-branch", "finish/x"], (s) => heard.push(s));
  assert.equal(stateGet(coreCtx(bare), "R-8", "base_branch"), "main");
  assert.equal(stateGet(coreCtx(bare), "R-8", "pr_into"), "");
  assert.match(heard.join(""), /assumed.*--base/);
  assert.ok(hasBranch(bare, "finish/x"));
});
