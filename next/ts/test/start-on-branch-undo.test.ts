// A plain take that fails after it has touched git takes it back: the local branch it made and HEAD, with no half-written state
// (task review-round-on-open-pr; layer 2). The state write is made to fail by a directory where its temporary file goes, which
// stops it on every system.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git } from "./kit.ts";
import { file, hasBranch, originRepo, quiet, stateText } from "./adopted-kit.ts";

const repo = originRepo("on-branch-undo");

const blockState = (dir: string, id: string): void => {
  fs.mkdirSync(path.join(dir, ".ai", "workspace", "tasks", id, `state.tmp.${process.pid}`));
};

test("a state that cannot be written leaves no local branch, HEAD where it was (detached too) and the state as it was", async (t) => {
  for (const detached of [false, true]) {
    const dir = repo(t);
    git(dir, "branch", "-q", "-D", "finish/x");
    if (detached) git(dir, "switch", "-q", "--detach", "main");
    const head = git(dir, "rev-parse", "HEAD");
    await file(dir, "R-1");
    const before = stateText(dir, "R-1");
    blockState(dir, "R-1");
    const ctx = coreCtx(dir);
    await assert.rejects(taskStart(ctx, ["R-1", "--on-branch", "finish/x", "--base", "main"], quiet), (e: Error) => !e.message.startsWith("task start:"));
    assert.ok(ctx.gitCalls.some((c) => / switch -q --no-guess finish\/x$/.test(` ${c}`)), ctx.gitCalls.join("\n"));
    assert.equal(git(dir, "branch", "--show-current").trim(), detached ? "" : "main");
    assert.equal(git(dir, "rev-parse", "HEAD"), head);
    assert.ok(!hasBranch(dir, "finish/x"), "the branch this run made is gone");
    assert.equal(stateText(dir, "R-1"), before);
  }
});

test("a branch that existed is never deleted by the undo", async (t) => {
  const dir = repo(t);
  await file(dir, "R-2");
  blockState(dir, "R-2");
  const ctx = coreCtx(dir);
  await assert.rejects(taskStart(ctx, ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet), (e: Error) => !e.message.startsWith("task start:"));
  assert.ok(ctx.gitCalls.some((c) => c.includes("switch -q --no-guess finish/x")), ctx.gitCalls.join("\n"));
  assert.ok(hasBranch(dir, "finish/x"));
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
});
