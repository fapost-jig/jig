// Moved from tests/housekeeping.t.sh (v0.51.2), task bash-tests-to-ts-5, block HK3: a phase's worktree leaves when it lands on its
// epic (ADR-0029 as amended 2026-09-22, ADR-0040) while its workspace waits for the epic to reach main, and the checkout guard: a
// purge target checked out in this checkout itself, which `_task_worktrees` never lists. `jig housekeeping` runs in-process on a
// project in a real git repository; the clock the refs move by is hk-run-helpers.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixtureTask, hkPlainProject, housekeeping, outOf, runtimePath, taskPath } from "./hk-policy-helpers.ts";
import { Clock } from "./hk-run-helpers.ts";
import { epicWorktreeTask, hasBranch, treeProject } from "./hk-tree-helpers.ts";
import { portPath } from "./helpers.ts";
import { git, jig } from "./task-helpers.ts";
import { noSymlinks } from "./fixture-helpers.ts";

const read = (p: string): string => fs.readFileSync(p, "utf8");
const log = (dir: string): string => read(runtimePath(dir, "housekeeping.log"));

// --- a phase's worktree leaves when it lands on its epic ---------------------------------------------------------------------

test("the worktree of a closed phase is removed before the epic lands, and its workspace waits", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await epicWorktreeTask(dir, new Clock(), "T-1", "consolidated");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`remove worktree ${wt}`), out);
  assert.ok(out.includes("T-1 status=consolidated remote=merged via=ancestry action=preserve flags=base-unreleased"), out);
  assert.ok(!out.includes("worktree-kept"), out);
  assert.ok(!fs.existsSync(wt));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
  assert.ok(hasBranch(dir, "task/T-1"), "the task branch was deleted");
  assert.ok(log(dir).includes(`task=T-1 worktree=${wt} action=remove`), log(dir));

  // The next run finds no worktree and keeps waiting for the epic, quietly.
  const again = await housekeeping(dir);
  assert.equal(again.code, 0, outOf(again));
  assert.ok(outOf(again).includes("waiting for epic/x to reach main: T-1"), outOf(again));
  assert.ok(!outOf(again).includes("needs you"), outOf(again));
});

test("a dirty phase worktree is kept and flagged", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await epicWorktreeTask(dir, new Clock(), "T-1", "consolidated");
  fs.writeFileSync(path.join(wt, "draft.txt"), "not reviewed yet\n");

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`worktree ${wt} kept (uncommitted-changes)`), out);
  assert.ok(out.includes("T-1 status=consolidated remote=merged via=ancestry action=preserve flags=base-unreleased,worktree-kept"), out);
  assert.ok(fs.existsSync(path.join(wt, "draft.txt")));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));

  assert.ok(outOf(await jig(dir, ["status"])).includes("worktrees kept: 1 task(s)"));

  const again = outOf(await housekeeping(dir));
  assert.ok(again.includes("needs you (1):"), again);
  assert.ok(again.includes(`  worktree kept, it has uncommitted changes (${wt}): T-1`), again);
});

test("the worktree of a merged task that is not yet closed stays, whatever the base", noSymlinks, async (t) => {
  // Closing is the human's confirmation (ADR-0030); until then the worktree stays beside the work.
  const dir = treeProject(t);
  const wt = await epicWorktreeTask(dir, new Clock(), "T-1", "ready");

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 3, outOf(r));
  assert.ok(outOf(r).includes("T-1 status=ready remote=merged via=ancestry action=preserve flags=needs-consolidation"), outOf(r));
  assert.ok(fs.existsSync(path.join(wt, "T-1.txt")));
  assert.ok(!log(dir).includes("worktree="), log(dir));
});

test("the worktree stays while the phase has not landed", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await epicWorktreeTask(dir, new Clock(), "T-1", "consolidated", false);

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("T-1 status=consolidated remote=unknown"), outOf(r));
  assert.ok(fs.existsSync(path.join(wt, "T-1.txt")));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
  assert.ok(!log(dir).includes("worktree="), log(dir));
});

test("a dry run removes no phase worktree and writes no log", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const wt = await epicWorktreeTask(dir, new Clock(), "T-1", "consolidated");

  const r = await housekeeping(dir, ["--dry-run", "--verbose"]);
  assert.ok(outOf(r).includes(`would-remove worktree ${wt}`), outOf(r));
  assert.ok(fs.existsSync(path.join(wt, "T-1.txt")));
  assert.ok(fs.existsSync(taskPath(dir, "T-1", "state")));
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")));
});

test("a phase is purged later, when its epic reaches main, with no worktree left", noSymlinks, async (t) => {
  const dir = treeProject(t);
  const c = new Clock();
  const wt = await epicWorktreeTask(dir, c, "T-1", "consolidated");
  await housekeeping(dir);
  assert.ok(!fs.existsSync(wt));

  c.tick();
  c.git(dir, "merge", "-q", "--no-ff", "-m", "merge epic/x into main", "epic/x");
  fs.writeFileSync(runtimePath(dir, "housekeeping.log"), "");

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("T-1 status=consolidated remote=merged via=ancestry action=purge"), outOf(r));
  assert.ok(!fs.existsSync(taskPath(dir, "T-1")));
  assert.ok(!log(dir).includes("worktree="), log(dir));
});

// --- the checkout guard (a purge target checked out in this checkout) ---------------------------------------------------------
// `_task_worktrees` never lists the checkout housekeeping itself runs from, so a task whose branch is checked out right here, not
// in a worktree, needs its own guard: uncommitted changes on that branch are most likely the task's own, and a `merged` verdict
// must not take the workspace from beside them.

/** A branch with one commit of its own merged into main and checked out here again, and the task that belongs to it. */
function taskBranchHere(t: { after(fn: () => void): void }, branch: string): { dir: string } {
  const dir = hkPlainProject(t);
  const fork = git(dir, "rev-parse", "HEAD").trim();
  const c = new Clock();
  c.tick();
  c.git(dir, "checkout", "-q", "-b", branch);
  fs.writeFileSync(path.join(dir, "own.txt"), "own\n");
  c.git(dir, "add", "own.txt");
  c.tick();
  c.git(dir, "commit", "-q", "-m", "own work");
  c.tick();
  c.git(dir, "checkout", "-q", "main");
  c.git(dir, "merge", "-q", "--no-ff", "-m", `merge ${branch}`, branch);
  c.tick();
  c.git(dir, "checkout", "-q", branch);
  fixtureTask(dir, "t", branch, "consolidated", `base_commit:${fork}`);
  return { dir };
}

test("the guard keeps this checkout with uncommitted changes on the purged branch", async (t) => {
  const { dir } = taskBranchHere(t, "task/here");
  fs.writeFileSync(path.join(dir, "uncommitted.txt"), "not reviewed yet\n");
  const proj = portPath(dir);

  const r = await housekeeping(dir, ["--verbose"]);
  const out = outOf(r);
  assert.equal(r.code, 0, out);
  assert.ok(out.includes(`checkout ${proj} kept (uncommitted-changes)`), out);
  assert.ok(out.includes("t status=consolidated remote=merged via=ancestry action=preserve flags=worktree-kept"), out);
  assert.ok(out.includes("needs you (1):"), out);
  assert.ok(out.includes("  this checkout has uncommitted changes on the task's branch: t"), out);
  assert.ok(fs.existsSync(taskPath(dir, "t")));
  assert.ok(log(dir).includes(`task=t worktree=${proj} action=keep reason=uncommitted-changes`), log(dir));

  assert.ok(outOf(await jig(dir, ["status"])).includes("worktrees kept: 1 task(s)"));
});

test("the guard does not block a clean checkout on the purged branch", async (t) => {
  // The tree is committed and clean, so the branch checked out here holds nothing the purge would take from beside it.
  const { dir } = taskBranchHere(t, "task/here-clean");

  const r = await housekeeping(dir, ["--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("t status=consolidated remote=merged via=ancestry action=purge"), outOf(r));
  assert.ok(!fs.existsSync(taskPath(dir, "t")));
});

test("a dry run past the guard writes no log", async (t) => {
  const { dir } = taskBranchHere(t, "task/here-dry");
  fs.writeFileSync(path.join(dir, "uncommitted.txt"), "not reviewed yet\n");

  const r = await housekeeping(dir, ["--dry-run", "--verbose"]);
  assert.equal(r.code, 0, outOf(r));
  assert.ok(outOf(r).includes("action=preserve flags=worktree-kept"), outOf(r));
  assert.ok(!fs.existsSync(runtimePath(dir, "housekeeping.log")));
});
