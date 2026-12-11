// What is left of a write's tree (`.git/jig/tree`): a directory in the way that git does not know, named with a code of its own
// and left for a person (housekeeping does not delete it either), and what git itself leaves on Windows after `worktree remove`
// — empty directories and links are cleared, never what a link points at, and a file is left for a person. Moved from
// tests/writes.t.sh (task bash-tests-to-ts-7), where a fake `git` on PATH planted the leftover; here a wrapper of the run's
// process runner does, right after the real `worktree remove` took a tree that was there. Rests on
// adr-20261104-a-write-goes-in-jigs-own-tree.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ExecFn } from "../src/core/exec.ts";
import { treeGone } from "./owntree-fixture-helpers.ts";
import { ownTree } from "./spec-json-helpers.ts";
import { add, bare, codeOf, lockRun, run, sibling, treePath } from "./writes-tree-helpers.ts";

const GONE = { tree: false, lock: false, worktrees: 1 };

test("a leftover tree with a file in it is named with a code of its own and left, by the write and by housekeeping", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  fs.mkdirSync(treePath(dir), { recursive: true });
  fs.writeFileSync(path.join(treePath(dir), "left.txt"), "left\n");
  let r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "tree-in-the-way");
  assert.ok(r.out.includes("delete that directory"), r.out);
  assert.ok(fs.existsSync(path.join(treePath(dir), "left.txt")));
  assert.equal(fs.existsSync(lockRun(dir)), false, "the lock outlives the write");
  await run(rig, ["housekeeping"]);
  assert.ok(fs.existsSync(path.join(treePath(dir), "left.txt")), "housekeeping deleted what git would not");
  fs.rmSync(treePath(dir), { recursive: true, force: true });
  r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);
});

test("a leftover tree git no longer knows is named too; an empty one is cleared", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  fs.mkdirSync(treePath(dir), { recursive: true });
  fs.writeFileSync(path.join(treePath(dir), ".git"), "gitdir: /nowhere/at/all\n");
  let r = await add(rig, "New");
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "tree-in-the-way");
  // Nothing but empty directories: nothing of a person's, and the next write clears it.
  fs.rmSync(treePath(dir), { recursive: true, force: true });
  fs.mkdirSync(path.join(treePath(dir), "a", "b"), { recursive: true });
  r = await add(rig, "New");
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);
});

/** The content a leftover's link points at, which must outlive it. */
function owner(t: { after(fn: () => void): void }): string {
  const dir = sibling(t, "owner");
  fs.mkdirSync(path.join(dir, "nested"), { recursive: true });
  fs.writeFileSync(path.join(dir, "state"), "kept\n");
  fs.writeFileSync(path.join(dir, "nested", "doc.md"), "nested, kept\n");
  return dir;
}

function ownerIntact(dir: string): void {
  assert.equal(fs.readFileSync(path.join(dir, "state"), "utf8"), "kept\n");
  assert.equal(fs.readFileSync(path.join(dir, "nested", "doc.md"), "utf8"), "nested, kept\n");
}

/** The fake `git` of the bash tests: after the real `worktree remove` took a tree that was there, `plant` leaves what Windows would. */
function leaving(dir: string, plant: () => void): { wrapExec: (inner: ExecFn) => ExecFn } {
  return {
    wrapExec: (inner) => async (cmd, args, opts) => {
      const removing = cmd === "git" && args.includes("worktree") && args.includes("remove");
      const was = fs.existsSync(treePath(dir));
      const r = await inner(cmd, args, opts);
      if (removing && was && r.code === 0) plant();
      return r;
    },
  };
}

test("links and empty directories git left of the tree are cleared, and what a link points at is not touched", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  const content = owner(t);
  const left = leaving(dir, () => {
    fs.mkdirSync(path.join(treePath(dir), "a", "b"), { recursive: true });
    fs.mkdirSync(path.join(treePath(dir), "c"), { recursive: true });
    fs.symlinkSync(content, path.join(treePath(dir), "borrowed"), "junction");
  });
  let r = await add(rig, "New", left);
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);
  ownerIntact(content);
  r = await add(rig, "Next", left);
  assert.equal(r.code, 0, r.err + r.out);
  assert.deepEqual(treeGone(dir), GONE);
  ownerIntact(content);
});

test("a file git left of the tree is left for a person, a link beside it still goes, and the next write names the tree in the way", async (t) => {
  const rig = bare(ownTree(t, "commit"));
  const { dir } = rig;
  const content = owner(t);
  const left = leaving(dir, () => {
    fs.mkdirSync(path.join(treePath(dir), "a"), { recursive: true });
    fs.writeFileSync(path.join(treePath(dir), "a", "held.txt"), "held\n");
    fs.symlinkSync(content, path.join(treePath(dir), "borrowed"), "junction");
  });
  let r = await add(rig, "New", left);
  assert.equal(r.code, 0, r.err + r.out);
  assert.ok(fs.existsSync(path.join(treePath(dir), "a", "held.txt")));
  assert.equal(fs.existsSync(path.join(treePath(dir), "borrowed")), false, "a link goes even beside a file");
  ownerIntact(content);
  r = await add(rig, "Next", left);
  assert.equal(r.code, 1);
  assert.equal(codeOf(r), "tree-in-the-way");
  assert.ok(fs.existsSync(path.join(treePath(dir), "a", "held.txt")));
  ownerIntact(content);
});
