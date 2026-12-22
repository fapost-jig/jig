// `jig upgrade --land` and the worktrees that hold the base (core/install/upgrade-land.ts `Land.run`, `stay`; convention-test-layers,
// layer 2): a base being rebased in another worktree is never moved, and is left alone when it needs no move; the refusals that protect
// stay from another branch — a base checked out elsewhere and a base with commits of its own, both named at once; a base checked out in
// another worktree while this one stands on the upgrade branch is refused; a linked worktree standing on the upgrade branch is never
// switched to the base. The upgrade branch and its merge are made by hand (`landTiny`). Moved from upgrade-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LAND_PR, addWorktree, branchOf, esc, hasRef, landRun, landTiny, rebasingMain } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a base being rebased in another worktree is never moved when it needs a move: the refusal says why, with the branch kept", async (t) => {
  // main is behind origin's: the move would fail, and the refusal says why.
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  rebasingMain(t, l.dir);
  const before = git(l.dir, "rev-parse", "main");
  const r = await landRun(l.dir, { rules: l.rules });
  has(r.refused?.message ?? "", "upgrade --land: main could not be fast-forwarded to origin/main (another worktree uses it, or it moved while this ran); nothing was changed");
  assert.equal(git(l.dir, "rev-parse", "main"), before);
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
});

test("a base being rebased in another worktree is left alone when it needs no move: the landing goes on", async (t) => {
  // main already is origin's: there is nothing to move, so the rebase in the other worktree is no reason to refuse.
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  git(l.dir, "branch", "-q", "-f", "main", "origin/main");
  rebasingMain(t, l.dir);
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  assert.match(r.out, new RegExp(`^upgrade: landed ${esc(BRANCH)} \\(${esc(LAND_PR)}\\); main at `, "m"));
  has(r.out, "this checkout stays on task/elsewhere");
  lacks(r.out, "could not be fast-forwarded");
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(branchOf(l.dir), "task/elsewhere");
  // The base already had the upgrade; the branch is still this clone's, and goes.
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), false);
});

test("from another branch the refusals that protect stay: a base checked out elsewhere and a base with commits of its own, both named at once", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "commit", "-q", "--allow-empty", "-m", "local only");
  const main = git(l.dir, "rev-parse", "main");
  git(l.dir, "checkout", "-q", "-b", "task/elsewhere");
  addWorktree(t, l.dir, "main");

  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused?.code, "upgrade-blocked");
  has(r.refused?.message ?? "", "main is checked out in another worktree; run `jig upgrade --land` there");
  has(r.refused?.message ?? "", "main here has commits origin/main does not have, so it cannot be fast-forwarded");
  assert.equal(git(l.dir, "rev-parse", "main"), main);
  assert.equal(branchOf(l.dir), "task/elsewhere");
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
});

test("a linked worktree standing on the upgrade branch is never switched to the base: the base moves as a ref and the branch waits", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", "-b", "elsewhere");
  const wt = addWorktree(t, l.dir, BRANCH);
  const r = await landRun(wt, { rules: l.rules });
  assert.equal(r.refused, undefined, r.err);
  lacks(r.out, "run `jig upgrade --land` in the main checkout");
  assert.match(r.out, new RegExp(`this checkout stays on ${esc(BRANCH)}`));
  assert.equal(branchOf(wt), BRANCH);
  assert.equal(git(l.dir, "rev-parse", "origin/main"), git(l.dir, "rev-parse", "main"));
  assert.equal(hasRef(l.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
});
