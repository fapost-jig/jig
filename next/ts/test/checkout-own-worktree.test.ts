// A paused task keeps the worktree Jig made for it (adr-20261227-a-pause-frees-the-checkout): only a checkout tasks share is freed.
// Another task started there would leave the paused one with no checkout and its worktree's path taken. Through the core
// (convention-test-layers, layer 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { physicalDir } from "../src/core/os/files.ts";
import { checkoutLines } from "../src/core/status/checkout.ts";
import { taskPause } from "../src/core/task/pause.ts";
import { taskStart } from "../src/core/task/start.ts";
import { commitAll, coreCtx, git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { has, head, lacks, refusal } from "./promote-kit.ts";

const quiet = (): void => undefined;

/** C-2, its status `status`, in the worktree Jig made for it and worked there a moment ago; C-3 filed. */
function worktree(t: TestCtx, status: string): { dir: string; root: string; wt: string } {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace\n.ai/runtime/\n.ai/config.local.yaml\ntrees/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  commitAll(dir, "base");
  const root = physicalDir(dir) as string;
  writeFile(dir, ".ai/config.local.yaml", `git.worktree_root: ${root}/trees\n`);
  writeFile(dir, ".ai/workspace/tasks/C-2/state", `task_id: C-2\nclass: T1\nstatus: ${status}\nbranch: C-2\nbase_commit: 0000000000000000000000000000000000000000\ncreated_at: 2026-11-27\n`);
  writeFile(dir, ".ai/workspace/tasks/C-3/state", "task_id: C-3\nclass: T1\nstatus: active\ncreated_at: 2026-11-27\n");
  writeFile(dir, ".ai/workspace/tasks/C-3/task.md", "# C-3\n\n## Goal\n\nDo it.\n");
  const wt = `${root}/trees/C-2`;
  git(dir, "worktree", "add", "-q", "-b", "C-2", wt);
  fs.symlinkSync(path.join(root, ".ai", "workspace"), path.join(wt, ".ai", "workspace"), "junction");
  writeFile(wt, ".ai/config.local.yaml", `git.worktree_root: ${root}/trees\n`);
  writeFile(wt, ".ai/runtime/working/C-2", "command: verify\n");
  return { dir, root, wt };
}

test("a pause does not give away the task's own worktree: another start is refused there, and nothing offers it", async (t) => {
  const { dir, root, wt } = worktree(t, "active");
  const said = (await taskPause(coreCtx(wt), ["C-2"], quiet)).out;
  has(said, `checkout: this worktree stays C-2's; start another task in ${root}\n`);
  lacks(said, "another task may start here");
  has((await checkoutLines(coreCtx(wt))).join("\n"), "checkout held by: task C-2; another task does not start here");
  const no = (await refusal(taskStart(coreCtx(wt), ["C-3"], quiet))).message;
  has(no, "this checkout is in use: it is the worktree of task C-2");
  has(no, "; C-2 is active, paused; start C-3 in its own worktree");
  lacks(no, "jig task pause C-2");
  assert.equal(head(wt), "C-2");
  // Nor once its session is over: the worktree is held by what it is, not by a record of work.
  for (const record of ["command: verify\nended: 2026-11-27T11:00:00Z\n", undefined]) {
    if (record === undefined) fs.rmSync(path.join(wt, ".ai", "runtime", "working"), { recursive: true });
    else writeFile(wt, ".ai/runtime/working/C-2", record);
    has((await refusal(taskStart(coreCtx(wt), ["C-3"], quiet))).message, "this checkout is in use: it is the worktree of task C-2");
    has((await checkoutLines(coreCtx(wt))).join("\n"), "checkout held by: task C-2; another task does not start here");
  }
  assert.equal(head(wt), "C-2");
  // The checkout the tasks share is not held by it.
  await taskStart(coreCtx(dir), ["C-3"], quiet);
});

test("a closed task's worktree is held by nobody", async (t) => {
  const { wt } = worktree(t, "consolidated");
  await taskStart(coreCtx(wt), ["C-3"], quiet);
  assert.equal(head(wt), "task/C-3");
});
