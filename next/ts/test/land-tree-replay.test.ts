// The temporary tree of a landing that does not stop for the agent (convention-test-layers, layer 2): a resolution replayed
// whole is committed in a tree prepared as one that stops is, since the project's own pre-commit hook runs there; after a
// push race the tree stays, with what was put in it. A lock file that moved is
// land-tree-race.test.ts, a tree that cannot stay land-tree-anew.test.ts. What the tree carries is land-tree.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { git } from "./kit.ts";
import { COUNTED_SETUP, PR, conflicting, landBase, landTree, preCommitNeedsVendor, resolvedRun, sendRun, setupRuns, stopThenResolve, taskFile, untrackedState } from "./land-kit.ts";
import { Hist, has, lacks } from "./promote-kit.ts";

const base = landBase("conflict");

test("after a push race the tree keeps what it was given: the second commit passes the project's hook, and worktree.setup ran once", async (t) => {
  const dir = await base(t);
  untrackedState(dir, COUNTED_SETUP);
  preCommitNeedsVendor(dir);
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  // Left by a check the agent ran there: a tree made anew would not have it.
  fs.writeFileSync(path.join(landTree(dir), "vendor", "autoload.php"), "of the first tree\n");
  new Hist("fixture").commit("staging", "staging: someone else's other.txt", { "other.txt": "someone else\n" }).apply(dir);

  const { r, rc } = await resolvedRun(dir, stub, note);
  assert.equal(rc, 0);
  has(r.out(), "merging again from a fresh fetch (push 2 of 3)");
  has(r.out(), `landed ${PR} on staging by a direct merge`);
  assert.equal(fs.readFileSync(path.join(dir, "hook-saw"), "utf8"), "of the first tree\nof the first tree\n");
  assert.equal(setupRuns(dir), 1);
  assert.equal(git(dir, "ls-tree", "-r", "--name-only", "origin/staging").includes("vendor"), false);
});

test("a merge whose every conflict is replayed is prepared before its commit; a failing worktree.setup is said and does not stop it", async (t) => {
  const dir = await base(t);
  untrackedState(dir, "worktree.setup: exit 4\n");
  const stub = conflicting(dir);
  const note = await stopThenResolve(dir, stub);
  // The resolution is known to rerere and its note is kept, as after a landing whose push was refused; the tree is gone.
  const tree = landTree(dir);
  git(tree, "-c", "rerere.enabled=true", "rerere");
  fs.copyFileSync(note, taskFile(dir, "land-note.md"));
  git(dir, "worktree", "remove", "--force", tree);
  preCommitNeedsVendor(dir);

  const { r, l } = await sendRun(dir, "task land", { stub });
  assert.equal(l.outcome, "landed", r.out() + r.err());
  assert.equal(fs.readFileSync(path.join(dir, "hook-saw"), "utf8"), "owner's vendor\n");
  has(r.err(), "task land: worktree.setup exited 4; the landing goes on without it");
  lacks(r.err(), "fix it and run");
});
