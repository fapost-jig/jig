// What becomes of the base here and of the older upgrade branches after an upgrade was merged (core/install/upgrade.ts `moveBase`,
// `superseded`, `treeNext`; convention-test-layers, layer 2): the base here is fast-forwarded to origin's, but never under a running
// `jig verify` nor from under a worktree that holds it, and the merge still stands; an older version's branch is named as superseded
// and left where it is, with the person's commit on it. The merge is made by hand: origin's `main` is moved to the upgrade's commit.
// Moved from upgrade-merge.test.ts; adr-20261007-a-merged-branch-leaves-with-its-work.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LABEL, addWorktree, branchOf, branchOn, exists, hasRef, listed, tiny, upgradeRun } from "./upgrade-kit.ts";
import { git, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

/** The tiny project with the upgrade merged on origin only: the base here is behind, and a run of the tail of a merge stands over it. */
function merged(t: TestCtx): { dir: string; r: ReturnType<typeof upgradeRun> } {
  const dir = tiny("github")(t);
  branchOn(dir, BRANCH);
  git(dir, "push", "-q", "origin", `refs/heads/${BRANCH}:refs/heads/main`);
  const r = upgradeRun(dir);
  r.u.effective();
  r.u.branch = BRANCH;
  r.u.prev = "main";
  r.u.d.to = LABEL;
  r.u.d.merged = true;
  return { dir, r };
}

test("the base here is moved to origin's after a merge, and the run says so", async (t) => {
  const { dir, r } = merged(t);
  await r.u.moveBase("main", r.u.shipForge());
  assert.equal(r.u.d.base, "fast-forwarded");
  assert.equal(git(dir, "rev-parse", "main"), git(dir, "rev-parse", "origin/main"));
  await r.u.treeNext("merged", "main");
  has(r.out(), "upgrade: main here moved to ");
});

test("the base is not moved under a running `jig verify`, and the merge still stands", async (t) => {
  const { dir, r } = merged(t);
  writeFile(dir, ".ai/runtime/verify/busy/run", `checkout: ${dir}\npid: ${process.ppid}\n`);
  const before = git(dir, "rev-parse", "main");
  await r.u.moveBase("main", r.u.shipForge());
  assert.equal(r.u.d.base, "verify-running");
  assert.equal(git(dir, "rev-parse", "main"), before, "the base moved under a verify");
  assert.equal(git(dir, "rev-parse", "origin/main"), git(dir, "rev-parse", `refs/heads/${BRANCH}`), "origin's base was fetched");
  await r.u.treeNext("merged", "main");
  has(r.out(), "next: main here has not moved, because `jig verify` is running in this checkout");
});

test("the base is not moved from under a worktree that holds it", async (t) => {
  const { dir, r } = merged(t);
  git(dir, "checkout", "-q", "-b", "task/elsewhere");
  addWorktree(t, dir, "main");
  const before = git(dir, "rev-parse", "main");
  await r.u.moveBase("main", r.u.shipForge());
  assert.equal(r.u.d.base, "checked-out-elsewhere");
  assert.equal(git(dir, "rev-parse", "main"), before);
  await r.u.treeNext("merged", "main");
  has(r.out(), "next: main here has not moved");
  // The base here has not moved, so the task branch is as new as it.
  lacks(r.out(), "is still on Jig");
});

test("an older version's branch is named as superseded and left where it is, with the person's commit on it", async (t) => {
  const { dir, r } = merged(t);
  const old = "jig/upgrade-0.41.0";
  branchOn(dir, old, { message: "a commit of a person on an old upgrade branch", files: { "human.txt": "human commit\n" } });
  git(dir, "checkout", "-q", old);
  const tip = git(dir, "rev-parse", "HEAD");
  // Another branch of an older version that main already holds is history, not superseded; a newer version's is not older.
  git(dir, "branch", "-q", "jig/upgrade-0.40.0", "origin/main~0");
  branchOn(dir, "jig/upgrade-10.0.0", { message: "Upgrade Jig 0.50.0 -> 10.0.0" });
  await r.u.moveBase("main", r.u.shipForge());
  await r.u.treeNext("merged", "main");
  assert.deepEqual(r.u.d.superseded, [old]);
  has(r.out(), `note: ${old} (here, origin) is superseded: main now has Jig ${LABEL}`);
  lacks(r.out(), "jig/upgrade-0.40.0");
  lacks(r.out(), "jig/upgrade-10.0.0");
  has(r.out(), `next: ${old} is an older upgrade branch and is no longer needed; \`git checkout main\``);
  assert.equal(branchOf(dir), old);
  assert.equal(git(dir, "rev-parse", "HEAD"), tip);
  assert.equal(exists(dir, "human.txt"), true);
  assert.equal(hasRef(dir, `refs/remotes/origin/${old}`), true);
  assert.equal(listed(dir, old), `* ${old}`, "the old branch was deleted");
});
