// What stands in the way of `jig upgrade --land`, named at once and before anything moves (core/install/upgrade-land.ts `Land.run`;
// convention-test-layers, layer 2): on the base a dirty tree is refused, and so is a base that cannot be fast-forwarded; from another
// branch a base checked out elsewhere and a base with commits of its own, both together; a base checked out in another worktree while
// this one stands on the upgrade branch. The branch stays and nothing moves. The upgrade branch and its merge are made by hand
// (`landTiny`). Moved from upgrade-land.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, addWorktree, branchOf, hasRef, landRun, landTiny } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("on the base a dirty tree is refused, and so is a base that cannot be fast-forwarded; the branch stays and HEAD does not move", async (t) => {
  const dirty = landTiny(t, "merged");
  fs.appendFileSync(path.join(dirty.dir, "README.md"), "work\n");
  const head = git(dirty.dir, "rev-parse", "HEAD");
  const r = await landRun(dirty.dir, { rules: dirty.rules });
  assert.equal(r.refused?.code, "upgrade-blocked");
  assert.ok(r.refused?.message.startsWith("upgrade --land: nothing was changed:\n  - the working tree has uncommitted changes"), r.refused?.message);
  assert.equal(git(dirty.dir, "rev-parse", "HEAD"), head);
  assert.equal(hasRef(dirty.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");

  const ahead = landTiny(t, "merged");
  git(ahead.dir, "commit", "-q", "--allow-empty", "-m", "local only");
  const tip = git(ahead.dir, "rev-parse", "HEAD");
  const f = await landRun(ahead.dir, { rules: ahead.rules });
  assert.equal(f.refused?.code, "upgrade-blocked");
  has(f.refused?.message ?? "", "main here has commits origin/main does not have, so it cannot be fast-forwarded");
  assert.equal(git(ahead.dir, "rev-parse", "HEAD"), tip);
  assert.equal(hasRef(ahead.dir, `refs/heads/${BRANCH}`), true, "the branch was deleted");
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

test("a base checked out in another worktree while this one stands on the upgrade branch is refused, and the checkout stays", async (t) => {
  const l = landTiny(t, "merged");
  git(l.dir, "checkout", "-q", BRANCH);
  addWorktree(t, l.dir, "main");
  const r = await landRun(l.dir, { rules: l.rules });
  assert.equal(r.refused?.code, "upgrade-blocked");
  has(r.refused?.message ?? "", "main is checked out in another worktree; run `jig upgrade --land` there");
  assert.equal(branchOf(l.dir), BRANCH);
});
