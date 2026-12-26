// A landing's tree a Jig up to 1.5.0 made beside the task's own worktree (convention-test-layers, layer 2): it is found by git's
// list of worktrees, goes on or is given up where it lies, and is never doubled; a tree Jig did not make there is never touched.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { PR, SENDS, conflicting, configSet, facts, landBase, landCall, landRun, landTree, landTreeAt, localSet, oldLandTree, refusal, remoteRef, resolveIn, resolvedRun, sendRun, shippedHead, taskFile, taskWorktree } from "./land-kit.ts";
import { Hist, has } from "./promote-kit.ts";

const base = landBase("conflict");

/** The task's worktree, and the conflict an older Jig stopped at beside it. */
async function begun(dir: string): Promise<string> {
  return landTreeAt(dir, oldLandTree(taskWorktree(dir)), shippedHead(dir));
}

test("a conflict waiting at the old place is said again, not started twice, and --resolved from the main checkout lands it", async (t) => {
  const dir = await base(t);
  const old = await begun(dir);
  const { r, l } = await sendRun(dir, "task land");
  assert.equal(l.rc, 5);
  has(r.out(), `resolve in ${old}:\n  ship.txt\n`);
  assert.ok(!fs.existsSync(landTree(dir)), "no second tree");

  // Origin moves meanwhile: the merge made again stays where the landing is.
  const note = resolveIn(dir, old);
  new Hist("fixture").commit("staging", "staging: someone else's other.txt", { "other.txt": "someone else\n" }).apply(dir);
  const done = await resolvedRun(dir, conflicting(dir), note);
  assert.equal(done.outcome, "landed");
  has(done.r.out(), "(push 2 of 3)");
  has(done.r.out(), `landed ${PR} on staging by a direct merge`);
  assert.equal(git(dir, "show", `${remoteRef(dir, "refs/heads/staging")}:ship.txt`), "ship change\nstaging change\n");
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(landTree(dir)));
});

test("at pr a plain land shows the conflict waiting at the old place, and makes no second tree", async (t) => {
  const dir = await base(t);
  localSet(dir, "agent.git_staging", "pr");
  const old = await begun(dir);
  const r = await landCall(dir, ["T-1"], { stub: conflicting(dir) });
  assert.equal(r.answer?.rc, 5, r.out + r.err);
  has(r.out, `resolve in ${old}:\n  ship.txt\n`);
  assert.ok(!fs.existsSync(landTree(dir)), "no second tree");
});

test("--abort from the main checkout takes the tree at the old place and the landing's files", async (t) => {
  const dir = await base(t);
  const old = await begun(dir);
  const r = landRun(dir);
  await r.landing().abort("task land", "T-1");
  assert.equal(r.out(), `task land: ${old} removed; nothing was sent\n`);
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(taskFile(dir, "land-conflicts")));
});

test("an old tree is known though the task's worktree beside it is gone", async (t) => {
  const dir = await base(t);
  const old = await begun(dir);
  fs.rmSync(`${dir}.worktrees/T-1/.ai/workspace/tasks`);
  git(dir, "worktree", "remove", "--force", `${dir}.worktrees/T-1`);
  const { r } = await sendRun(dir, "task land");
  has(r.out(), `resolve in ${old}:`);

  // Under a relative git.worktree_root too, which is then the main checkout's.
  configSet(dir, "git.worktree_root", `../${path.basename(dir)}.worktrees`);
  git(dir, "worktree", "remove", "--force", old);
  const relative = landTreeAt(dir, `${landTree(dir).replace(/\/\.land-T-1$/, "")}/${path.basename(dir)}.worktrees/.land-T-1`, shippedHead(dir));
  const again = await sendRun(dir, "task land");
  has(again.r.out(), `resolve in ${relative}:`);
});

test("an old tree with no merge in progress is left and named, and --abort takes both", async (t) => {
  const dir = await base(t);
  const old = landTreeAt(dir, oldLandTree(taskWorktree(dir)));
  const { r, l } = await sendRun(dir, "task land");
  assert.equal(l.rc, 5);
  has(r.out(), `resolve in ${landTree(dir)}:`);
  has(r.out(), `task land: another tree of a landing of T-1 is left as it is: ${old}; jig task land T-1 --abort removes every one\n`);
  assert.ok(fs.existsSync(old));
  const a = landRun(dir);
  await a.landing().abort("task land", "T-1");
  assert.equal(a.out(), `task land: ${landTree(dir)} removed; nothing was sent\ntask land: ${old} removed; nothing was sent\n`);
  assert.ok(!fs.existsSync(old));
});

test("a merge in progress where Jig would not make it stops the landing by name, and --abort touches neither it nor the records", async (t) => {
  const dir = await base(t);
  taskWorktree(dir);
  // The place a git.worktree_root changed since then named.
  const away = landTreeAt(dir, `${landTree(dir).replace(/\/\.land-T-1$/, "")}/before/.land-T-1`, shippedHead(dir));
  const r = landRun(dir, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  const why = `git lists ${away}, a tree of a landing of T-1 where Jig would not make it now`;
  has((await refusal(r.landing().send("task land", "T-1", facts(), shippedHead(dir)))).message, why);
  has((await refusal(r.landing().resolved("task land", "T-1", facts(), shippedHead(dir), resolveIn(dir, away)))).message, why);
  assert.ok(!fs.existsSync(landTree(dir)));
  has((await refusal(r.landing().abort("task land", "T-1"))).message, why);
  assert.ok(fs.existsSync(away));
  assert.ok(fs.existsSync(taskFile(dir, "land-conflicts")));

  // Named again as the root, it is the landing's own.
  configSet(dir, "git.worktree_root", away.replace(/\/\.land-T-1$/, ""));
  const { l } = await sendRun(dir, "task land");
  assert.equal(l.rc, 5);
});

test("a worktree with a branch out, and another task's tree, are not this landing's", async (t) => {
  const dir = await base(t);
  const wt = taskWorktree(dir);
  const own = oldLandTree(wt);
  git(dir, "worktree", "add", "-q", "-b", "mine", own, "main");
  const other = landTreeAt(dir, `${wt}.worktrees/.land-T-10`);
  const r = landRun(dir);
  await r.landing().abort("task land", "T-1");
  assert.equal(r.out(), "task land: no landing in progress for T-1\n");
  assert.ok(fs.existsSync(own));
  assert.ok(fs.existsSync(other));
});
