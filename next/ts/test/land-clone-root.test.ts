// Where a landing's temporary tree lies (convention-test-layers, layer 2): one place for the clone, whichever of its checkouts
// `jig task land` or `jig task ship` runs in, so that what one began another finishes or gives up.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { portPath } from "./helpers.ts";
import { git } from "./kit.ts";
import { PR, configSet, conflicting, landBase, landRun, landTree, localSet, resolve, resolvedRun, sendRun, taskFile, taskWorktree } from "./land-kit.ts";
import { has } from "./promote-kit.ts";

const base = landBase("conflict");
const treeFrom = (dir: string): string => landRun(dir).landing().treePath("T-1");

test("a conflict begun in the task's own worktree stops in the clone's one place, and --resolved from the main checkout lands it", async (t) => {
  const dir = await base(t);
  const wt = taskWorktree(dir);
  const tree = landTree(dir);
  const { r, l } = await sendRun(wt, "task land");
  assert.equal(l.rc, 5);
  has(r.out(), `resolve in ${tree}:\n  ship.txt\n`);
  assert.ok(!fs.existsSync(`${wt}.worktrees`), "nothing is made beside the task's worktree");

  const done = await resolvedRun(dir, conflicting(dir), resolve(dir));
  assert.equal(done.outcome, "landed");
  has(done.r.out(), `landed ${PR} on staging by a direct merge`);
  assert.ok(!fs.existsSync(tree));
});

test("a landing begun in the main checkout is given up from the task's worktree", async (t) => {
  const dir = await base(t);
  const wt = taskWorktree(dir);
  const tree = landTree(dir);
  await sendRun(dir, "task land");
  const r = landRun(wt);
  await r.landing().abort("task land", "T-1");
  assert.equal(r.out(), `task land: ${tree} removed; nothing was sent\n`);
  assert.ok(!fs.existsSync(tree));
  assert.ok(!git(dir, "worktree", "list", "--porcelain").includes(".land-T-1"));
  assert.ok(!fs.existsSync(taskFile(dir, "land-conflicts")));
});

test("git.worktree_root is the main checkout's: relative or absolute, the project's or the clone's own, it names one place", async (t) => {
  const dir = await base(t);
  const wt = taskWorktree(dir);
  const beside = portPath(path.dirname(dir));
  configSet(dir, "git.worktree_root", `../${path.basename(dir)}.worktrees/trees`);
  const relative = `${beside}/${path.basename(dir)}.worktrees/trees/.land-T-1`;
  assert.equal(treeFrom(dir), relative);
  assert.equal(treeFrom(wt), relative);
  // Another value on the task's branch moves nothing.
  configSet(wt, "git.worktree_root", "../elsewhere");
  assert.equal(treeFrom(wt), relative);

  localSet(dir, "git.worktree_root", `${portPath(dir)}.worktrees/own`);
  assert.equal(treeFrom(dir), `${portPath(dir)}.worktrees/own/.land-T-1`);
  assert.equal(treeFrom(wt), `${portPath(dir)}.worktrees/own/.land-T-1`);
});

test("a root spelled through a link is one place from both checkouts too", async (t) => {
  const dir = await base(t);
  const wt = taskWorktree(dir);
  fs.symlinkSync(`${dir}.worktrees`, `${dir}.link`, "junction");
  t.after(() => fs.rmSync(`${dir}.link`, { force: true }));
  configSet(dir, "git.worktree_root", `../${path.basename(dir)}.link`);
  assert.equal(treeFrom(dir), landTree(dir));
  assert.equal(treeFrom(wt), landTree(dir));
});
