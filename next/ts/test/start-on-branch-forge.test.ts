// With no --base and no cache row the forge's open pull request names the base, and a branch whose pull request is merged is not
// taken; a forge that does not answer changes nothing (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { stateGet } from "../src/core/task/read.ts";
import { taskStart } from "../src/core/task/start.ts";
import { coreCtx, git, writeFile } from "./kit.ts";
import { file, originRepo, quiet } from "./adopted-kit.ts";
import { Stub } from "./forge-stub.ts";
import { PR, landRun } from "./land-kit.ts";

const repo = originRepo("on-branch-forge", "git.base_branch: main\nforge: github\n");

/** A run whose forge is the fake one; no head of a shipped task is read. */
function run(dir: string): ReturnType<typeof landRun> {
  const stub = new Stub(dir);
  stub.head = "0";
  return landRun(dir, { stub });
}

function project(t: Parameters<typeof repo>[0]): string {
  const dir = repo(t);
  git(dir, "branch", "-q", "release", "main");
  git(dir, "push", "-q", "origin", "release");
  return dir;
}

test("the forge's open pull request names the base; a merged one refuses the take; a failing forge changes nothing", async (t) => {
  const open = project(t);
  await file(open, "R-1");
  const a = run(open);
  a.stub.heads = `release\t${PR}\t`;
  await taskStart(a.ctx, ["R-1", "--on-branch", "finish/x"], quiet);
  assert.equal(stateGet(a.ctx, "R-1", "base_branch"), "release");
  assert.equal(stateGet(a.ctx, "R-1", "pr_into"), "release");

  const merged = project(t);
  await file(merged, "R-2");
  const b = run(merged);
  b.stub.history = `main\t${PR}\t2026-12-26T00:00:00Z`;
  await assert.rejects(taskStart(b.ctx, ["R-2", "--on-branch", "finish/x", "--base", "main"], quiet), /its pull request is merged/);
  assert.equal(stateGet(coreCtx(merged), "R-2", "branch"), "");

  const down = project(t);
  await file(down, "R-3");
  const c = run(down);
  c.ctx.forge.rules.unshift({ cmd: "gh", match: /^pr list/, answer: { code: 1, stderr: "HTTP 502\n" } });
  await taskStart(c.ctx, ["R-3", "--on-branch", "finish/x"], quiet);
  assert.equal(stateGet(c.ctx, "R-3", "base_branch"), "main");
});

test("a cache row that still says open does not hide a pull request merged since", async (t) => {
  const dir = project(t);
  await file(dir, "R-4");
  writeFile(dir, ".ai/runtime/forge-cache", `finish/x\tmain\topen\t-\t2026-12-26T00:00:00Z\t-\t${PR}\n`);
  const r = run(dir);
  r.stub.history = `main\t${PR}\t2026-12-26T00:00:00Z`;
  await assert.rejects(taskStart(r.ctx, ["R-4", "--on-branch", "finish/x"], quiet), /its pull request is merged/);
  assert.equal(stateGet(coreCtx(dir), "R-4", "branch"), "");
});
