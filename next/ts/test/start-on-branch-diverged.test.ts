// What `jig task start <id> --on-branch` refuses against origin: a branch that diverged, a fast-forward git refuses, and one behind
// that another worktree holds (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import type { ExecFn } from "../src/core/exec.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, originAhead, originRepo, quiet, stateText } from "./adopted-kit.ts";

const repo = originRepo("on-branch-origin");

test("a diverged branch is refused with both tips as they were; a fast-forward git refuses is not passed over", async (t) => {
  const dir = repo(t);
  originAhead(dir);
  git(dir, "switch", "-q", "finish/x");
  writeFile(dir, "mine.txt", "mine\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "mine");
  git(dir, "switch", "-q", "main");
  const local = git(dir, "rev-parse", "finish/x");
  const remote = git(dir, "rev-parse", "origin/finish/x");
  await file(dir, "R-4");
  const before = stateText(dir, "R-4");
  await assert.rejects(taskStart(coreCtx(dir), ["R-4", "--on-branch", "finish/x"], quiet), /have diverged/);
  assert.equal(git(dir, "rev-parse", "finish/x"), local);
  assert.equal(git(dir, "rev-parse", "origin/finish/x"), remote);
  assert.equal(stateText(dir, "R-4"), before);

  const behind = repo(t);
  originAhead(behind);
  await file(behind, "R-5");
  const refused = (inner: ExecFn): ExecFn => (cmd, args, o) =>
    cmd === "git" && args.includes("update-ref") ? Promise.resolve({ code: 1, stdout: Buffer.from(""), stderr: Buffer.from("locked\n") }) : inner(cmd, args, o);
  await assert.rejects(taskStart(coreCtx(behind, { wrapExec: refused }), ["R-5", "--on-branch", "finish/x", "--base", "main"], quiet), /could not fast-forward/);
  assert.equal(stateGet(coreCtx(behind), "R-5", "branch"), "");
  assert.equal(git(behind, "branch", "--show-current").trim(), "main");
});

test("a branch behind origin that another worktree holds is refused before anything is written", async (t) => {
  const dir = repo(t);
  originAhead(dir);
  const wt = `${dir}.wt-stale`;
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", wt, "finish/x");
  const stale = git(dir, "rev-parse", "finish/x");
  await file(dir, "R-6");
  const before = stateText(dir, "R-6");
  await assert.rejects(taskStart(coreCtx(dir), ["R-6", "--on-branch", "finish/x", "--base", "main"], quiet), (e: Error) => e.message.includes("behind origin") && e.message.includes("wt-stale"));
  assert.equal(git(dir, "rev-parse", "finish/x"), stale);
  assert.equal(stateText(dir, "R-6"), before);
});
