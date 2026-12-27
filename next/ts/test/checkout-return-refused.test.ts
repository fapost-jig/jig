// What `jig checkout task <id>` refuses, each before anything changed (fapost-jig/jig#1055, adr-20261227-a-pause-frees-the-checkout),
// through the core (convention-test-layers, layer 2). The return itself is checkout-return.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkoutTask } from "../src/core/checkout/task.ts";
import { physicalDir } from "../src/core/os/files.ts";
import { taskResume } from "../src/core/task/pause.ts";
import { commitAll, coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { has, lacks, refusal } from "./promote-kit.ts";

const quiet = (): void => undefined;
const state = (id: string): string => `.ai/workspace/tasks/${id}/state`;
const task = (id: string, branch: string, status = "active"): string =>
  `task_id: ${id}\nclass: T1\nstatus: ${status}\n${branch === "" ? "" : `branch: ${branch}\nbase_commit: 0000000000000000000000000000000000000000\n`}created_at: 2026-11-27\n`;

/** On `C-2`, whose task works here; C-1 paused on `C-1`, C-3 filed, C-4 closed, C-5 on a branch this clone lacks. */
const project = repoOnce("checkout-return-refused", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, "sample", "base\n");
  commitAll(dir, "base");
  git(dir, "branch", "C-1");
  git(dir, "branch", "C-4");
  git(dir, "switch", "-q", "-c", "C-2");
  writeFile(dir, state("C-1"), `${task("C-1", "C-1")}paused: true\npaused_at: 2026-11-27\n`);
  writeFile(dir, state("C-2"), `${task("C-2", "C-2")}paused: true\npaused_at: 2026-11-27\n`);
  writeFile(dir, state("C-3"), task("C-3", ""));
  writeFile(dir, state("C-4"), task("C-4", "C-4", "consolidated"));
  writeFile(dir, state("C-5"), task("C-5", "C-5"));
  writeFile(dir, ".ai/runtime/working/C-2", "command: task set C-2 class T1\n");
  return dir;
});

const at = (dir: string): string => git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim();

/** The refusal of a return to `id`, HEAD and the task's state found as they were. */
async function refused(dir: string, id = "C-1", root = dir): Promise<string> {
  const before = [at(root), readFile(dir, state(id))];
  const e = await refusal(checkoutTask(async () => coreCtx(root), [id], quiet));
  assert.deepEqual([at(root), readFile(dir, state(id))], before, "a refused return changed something");
  return e.message;
}

test("a return is refused over changed, untracked and conflicted files, which it names", async (t) => {
  const dir = project(t);
  writeFile(dir, "sample", "mine\n");
  let said = await refused(dir);
  has(said, "sample");
  lacks(said, "untracked");
  git(dir, "checkout", "-q", "sample");
  writeFile(dir, "left.txt", "left\n");
  said = await refused(dir);
  has(said, "left.txt");
  has(said, "may be another task's");
  fs.rmSync(path.join(dir, "left.txt"));

  // Both branches changed the line: a stash that does not apply leaves an unmerged path.
  writeFile(dir, "sample", "stashed\n");
  git(dir, "stash", "push", "-q");
  writeFile(dir, "sample", "committed\n");
  commitAll(dir, "in the way");
  assert.throws(() => git(dir, "stash", "apply", "-q"));
  has(await refused(dir), "sample");
});

test("a return is refused while another task holds the checkout, and not by one that is paused", async (t) => {
  const dir = project(t);
  writeFile(dir, state("C-2"), task("C-2", "C-2"));
  has(await refused(dir), "this checkout is in use: task C-2");
  writeFile(dir, state("C-2"), `${task("C-2", "C-2")}paused: true\n`);
  await checkoutTask(async () => coreCtx(dir), ["C-1"], quiet);
  assert.equal(at(dir), "C-1");
});

test("a return is refused for a task with no branch to go to: unknown, not started, closed, its branch missing here", async (t) => {
  const dir = project(t);
  has((await refusal(checkoutTask(async () => coreCtx(dir), ["C-9"], quiet))).message, "unknown task: C-9");
  has(await refused(dir, "C-3"), "C-3 is not started; begin it with jig task start C-3");
  has(await refused(dir, "C-4"), "C-4 is consolidated");
  has(await refused(dir, "C-5"), "there is no branch C-5 in this clone");
});

test("a return is refused from a detached HEAD, whose commits may be on no branch", async (t) => {
  const dir = project(t);
  git(dir, "switch", "-q", "--detach");
  has(await refused(dir), "HEAD is detached");
});

test("a return is refused where the branch is open in another worktree, and in the worktree Jig made for another task", async (t) => {
  const dir = project(t);
  const root = physicalDir(dir) as string;
  writeFile(dir, ".ai/config.local.yaml", `git.worktree_root: ${root}/trees\n`);
  const wt = `${root}/trees/C-4`;
  git(dir, "worktree", "add", "-q", wt, "C-4");
  fs.symlinkSync(path.join(root, ".ai", "workspace"), path.join(wt, ".ai", "workspace"), "junction");
  const said = await refused(dir, "C-1", wt);
  has(said, "this checkout is the worktree of task C-4");
  has(said, root);

  // The resume there names the branch and offers no command that would refuse.
  const r = await taskResume(coreCtx(wt), ["C-1"], quiet);
  has(r.out, "checkout: this checkout is on C-4, not on C-1");
  lacks(r.out, "jig checkout task");

  const own = `${root}/elsewhere`;
  git(dir, "worktree", "add", "-q", own, "C-1");
  has(await refused(dir), `C-1 is checked out in ${own}`);
});
