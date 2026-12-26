// What the temporary tree of a conflicting landing holds besides what git tracks (convention-test-layers, layer 2): the same as
// a task's worktree, from the checkout that owns the task — the profiles' `carry` and `worktree.carry` as copies, `worktree.share`
// as a mirror of links — and nothing of it where git could take it into the merge commit. `worktree.setup` in the tree is
// land-tree-setup.test.ts; a landing that does not stop, and a push race, land-tree-replay.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { COUNTED_SETUP, SENDS, conflicting, facts, landBase, landRun, landTree, sendRun, setupRuns, shippedHead, untrackedState } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { portPath } from "./helpers.ts";

const base = landBase("conflict");
const isLink = (p: string): boolean => fs.lstatSync(p).isSymbolicLink();

test("the tree a conflict stops in holds copies of the carried state and links to the shared, and git sees none of it", async (t) => {
  const dir = await base(t);
  untrackedState(dir);
  const { r, l } = await sendRun(dir, "task ship");
  const tree = landTree(dir);
  assert.equal(l.rc, 5);
  assert.equal(fs.readFileSync(path.join(tree, "vendor", "autoload.php"), "utf8"), "owner's vendor\n");
  assert.equal(fs.readFileSync(path.join(tree, ".env.testing"), "utf8"), "DB=testing\n");
  has(r.err(), "task ship: carried vendor, .env.testing (");
  has(r.err(), "task ship: shared packages: linked 2 entries");

  // A copy: what a check writes there is not the owner's.
  assert.ok(!isLink(path.join(tree, "vendor")) && !isLink(path.join(tree, "vendor", "autoload.php")));
  writeFile(tree, "vendor/autoload.php", "changed in the tree\n");
  assert.equal(fs.readFileSync(path.join(dir, "vendor", "autoload.php"), "utf8"), "owner's vendor\n");

  assert.equal(git(tree, "status", "--porcelain").trim(), "AA ship.txt");

  // The tree goes with the landing; what it linked stays the owner's.
  assert.ok(isLink(path.join(tree, "packages", "one")));
  await landRun(dir).landing().abort("task land", "T-1");
  assert.ok(!fs.existsSync(tree));
  assert.equal(fs.readFileSync(path.join(dir, "packages", "one", "one.php"), "utf8"), "one\n");
  assert.equal(fs.readFileSync(path.join(dir, "packages", "two", "two.php"), "utf8"), "two\n");
});

test("a declared path git does not ignore is not left in the tree: `git add -A` there would put it on the staging branch", async (t) => {
  const dir = await base(t);
  untrackedState(dir);
  fs.writeFileSync(path.join(dir, ".git", "info", "exclude"), "vendor/\npackages/\n");
  const { r } = await sendRun(dir, "task land");
  const tree = landTree(dir);
  has(r.err(), "task land: not carrying .env.testing: git does not ignore it, and anything git can see in this tree can go into the merge commit; add it to .gitignore in a change of its own; for this landing put it there by hand and do not `git add` it");
  assert.ok(!fs.existsSync(path.join(tree, ".env.testing")));
  git(tree, "add", "-A");
  assert.equal(git(tree, "diff", "--cached", "--name-only", "HEAD").trim(), "ship.txt");
});

test("landed from the task's own worktree, the tree is filled from the checkout that owns the task", async (t) => {
  const dir = await base(t);
  untrackedState(dir);
  const own = `${dir}.worktrees/T-1`;
  git(dir, "checkout", "-q", "main");
  git(dir, "worktree", "add", "-q", own, "task/T-1");
  fs.mkdirSync(path.join(own, ".ai", "workspace"), { recursive: true });
  fs.symlinkSync(path.join(dir, ".ai", "workspace", "tasks"), path.join(own, ".ai", "workspace", "tasks"), "junction");
  fs.copyFileSync(path.join(dir, ".ai", "config.yaml"), path.join(own, ".ai", "config.yaml"));
  fs.cpSync(path.join(dir, ".ai", "profiles"), path.join(own, ".ai", "profiles"), { recursive: true });
  writeFile(own, "vendor/autoload.php", "the worktree's vendor\n");

  const r = landRun(own, { stub: conflicting(dir) });
  r.forge.shipSends = SENDS;
  const l = r.landing();
  await l.send("task land", "T-1", facts(), shippedHead(dir));
  assert.equal(l.rc, 5);
  const tree = l.treePath("T-1");
  assert.notEqual(portPath(tree), portPath(own));
  assert.equal(fs.readFileSync(path.join(tree, "vendor", "autoload.php"), "utf8"), "owner's vendor\n");
});

test("a pull request that merges cleanly makes no tree, so nothing is copied and worktree.setup does not run", async (t) => {
  const dir = await landBase("shipped")(t);
  untrackedState(dir, COUNTED_SETUP);
  const stub = conflicting(dir);
  stub.mergeable = "MERGEABLE";
  const { r, l } = await sendRun(dir, "task land", { stub });
  assert.equal(l.outcome, "landed", r.out());
  assert.ok(!fs.existsSync(landTree(dir)));
  assert.equal(setupRuns(dir), 0);
  assert.equal(r.err(), "");
});
