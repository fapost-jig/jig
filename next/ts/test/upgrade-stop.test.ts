// Who stops a run of `jig upgrade` in the checkout (core/install/upgrade.ts `stopReasons`, `preflight`;
// adr-20260930-an-upgrade-is-a-unit-of-work, amended 2026-10-05): a started task whose branch is checked out here, with the
// words that send each reader the right way, and a `jig verify` running here; not a record of a session or of a task on
// another branch. What else stops a run is in upgrade-checkout.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { configSet, has, lacks } from "./promote-kit.ts";
import { fakeSource, refusal, tiny, upgradeRun } from "./upgrade-kit.ts";
import { commitAll, git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";

const github = tiny("github");
const STATE = "task_id: T-1\nclass: T1\nstatus: active\nbranch: task/T-1\ncreated_at: 2026-11-27\n";

/** The tiny project with no origin, on main. */
function noOrigin(t: TestCtx): string {
  const dir = github(t);
  git(dir, "remote", "remove", "origin");
  return dir;
}

function started(dir: string): void {
  writeFile(dir, ".ai/workspace/tasks/T-1/state", STATE);
  writeFile(dir, ".ai/runtime/working/T-1", "command: verify\n");
}

const reasons = (dir: string, src: string): Promise<string[]> => upgradeRun(paths.fromOs(dir)).u.stopReasons(src, "checkout");

test("a session's record and a task whose branch is not checked out do not stop, nor does a task with one branch for everything", async (t) => {
  const dir = noOrigin(t);
  git(dir, "branch", "task/T-1");
  started(dir);
  writeFile(dir, ".ai/runtime/working/708010ad-0000-4000-8000-000000000000", "command: status\n");
  const src = fakeSource(t);
  assert.deepEqual(await reasons(dir, src), []);

  git(dir, "checkout", "-q", "task/T-1");
  configSet(dir, "git.branch_per_task", "false");
  commitAll(dir, "one branch");
  assert.deepEqual(await reasons(dir, src), []);
});

test("a task on the checked-out branch is named with its record and the way out, and nothing is changed", async (t) => {
  const dir = noOrigin(t);
  git(dir, "checkout", "-q", "-b", "task/T-1");
  started(dir);
  const head = git(dir, "rev-parse", "HEAD");

  const e = await refusal(upgradeRun(paths.fromOs(dir)).u.preflight(fakeSource(t), false, "checkout"));

  assert.equal(e.code, "upgrade-blocked");
  has(e.message, "upgrade: nothing was changed:");
  has(e.message, "task T-1 is started and its branch task/T-1 is checked out here (record .ai/runtime/working/T-1)");
  has(e.message, "`jig task start T-1 --worktree`");
  has(e.message, "if another session is still working on it, run the upgrade when it has finished");
  // No age and no advice to delete the record: this very run has just rewritten it.
  lacks(e.message, " ago");
  lacks(e.message, "delete");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
});

test("in a task's own worktree the run is sent to the main checkout", async (t) => {
  const dir = noOrigin(t);
  const wt = path.join(tmpDir(t), "wt");
  git(dir, "worktree", "add", "-q", "-b", "task/T-1", wt);
  started(wt);

  const out = await reasons(wt, fakeSource(t));

  assert.equal(out.length, 1, out.join("\n"));
  has(out[0] as string, "task T-1 is started and its branch task/T-1 is checked out here");
  has(out[0] as string, "run `jig upgrade` in the main checkout instead");
  lacks(out[0] as string, "--worktree");
});

test("a worktree of a bare repository has no main checkout to name", async (t) => {
  const dir = noOrigin(t);
  const root = tmpDir(t);
  const bare = path.join(root, "bare.git");
  const wt = path.join(root, "bare-wt");
  git(dir, "clone", "-q", "--bare", ".", bare);
  git(bare, "worktree", "add", "-q", "-b", "task/T-1", wt, "main");
  started(wt);

  const out = await reasons(wt, fakeSource(t));

  assert.equal(out.length, 1, out.join("\n"));
  lacks(out[0] as string, "in the main checkout");
  has(out[0] as string, "`jig task start T-1 --worktree`");
});

test("a `jig verify` running in this checkout stops the run until it has finished", async (t) => {
  const dir = noOrigin(t);
  const src = fakeSource(t);
  // A live process that is not this run's own: a record of the run itself is never a holder.
  writeFile(dir, ".ai/runtime/verify/busy/run", `checkout: ${paths.fromOs(dir)}\npid: ${process.ppid}\n`);
  const out = await reasons(dir, src);
  assert.equal(out.length, 1, out.join("\n"));
  has(out[0] as string, "`jig verify` is running in this checkout");

  fs.rmSync(path.join(dir, ".ai/runtime/verify/busy"), { recursive: true });
  assert.deepEqual(await reasons(dir, src), []);
});
