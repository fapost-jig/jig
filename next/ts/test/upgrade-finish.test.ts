// The commit of an upgrade built in Jig's own tree (core/install/upgrade.ts `treeBegin`, `finishTree`, `fallBack`;
// convention-test-layers, layer 2): where the install would have changed the tree the test changes it (`touchTree`), and the commit is
// made on a branch cut for it; a pre-commit hook that needs the project's dependencies sends the run to the checkout, a commit git
// refuses with no hook to blame is refused and leaves nothing behind, an install that changed nothing leaves no branch, and the
// checkout the fall-back goes to must not be busy with other work. The forge is the fake `gh`; the run stops at a push (the
// person merges). Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { test } from "node:test";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, branchOf, hasRef, listed, merging, refusal, touchTree, treeGone, upgradeRun } from "./upgrade-kit.ts";
import type { MergingGh } from "./upgrade-kit.ts";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

/** A run begun in Jig's tree of a project whose person merges (`upgrade.merge: human`) and whose agent pushes. */
async function begun(t: TestCtx, level = "push"): Promise<{ dir: string; remote: string; gh: MergingGh; r: ReturnType<typeof upgradeRun> }> {
  const { dir, remote, gh } = merging(t, level);
  localSet(dir, "upgrade.merge", "human");
  const r = upgradeRun(dir, { gh });
  r.u.effective();
  await r.u.treeBegin(LABEL, LABEL);
  return { dir, remote, gh, r };
}

test("the change made in the tree is committed on a branch cut for it, and the checkout is not touched", async (t) => {
  const { dir, remote, r } = await begun(t);
  const head = git(dir, "rev-parse", "HEAD");
  touchTree(r.u);
  await r.u.finishTree(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  const said = r.both();
  has(said, `upgrade: working on branch ${BRANCH}, cut from main`);
  assert.match(r.out(), /^committed [0-9a-f]{7,}$/m);
  assert.equal(r.u.branch, BRANCH);
  assert.equal(r.u.created, true);
  assert.equal(r.u.d.outcome, "upgraded");
  assert.equal(r.u.d.commit, git(dir, "rev-parse", `refs/heads/${BRANCH}`).trim());
  assert.equal(git(dir, "log", "-1", "--format=%s", BRANCH).trim(), `Upgrade Jig ${FROM} -> ${LABEL}`);
  assert.match(git(dir, "show", `${BRANCH}:.ai/manifest`), /^jig\.version: 9\.9\.9$/m);
  // The upgrade was pushed, the pull request is the person's, and the tree and the lock are given back.
  assert.equal(r.u.d.pushed, true);
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true);
  has(said, "the pull request is yours");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.equal(branchOf(dir), "main");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(git(dir, "status", "--porcelain").split("\n").filter((l) => l !== "" && !l.startsWith("??")).length, 0);
});

/** A commit git refuses (a signing program that does not exist), with or without a pre-commit hook git cannot run: the refusal stays `commit-refused` and leaves nothing behind. */
async function refusedCommit(t: TestCtx, deadHook?: string): Promise<void> {
  const { dir, r } = await begun(t);
  git(dir, "config", "commit.gpgsign", "true");
  git(dir, "config", "gpg.program", path.join(dir, "no-such-gpg-program"));
  if (deadHook !== undefined) {
    // A pre-commit hook that cannot be run is no hook to blame (git says it was ignored).
    fs.mkdirSync(path.join(dir, ".git/hooks"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git/hooks/pre-commit"), deadHook);
    fs.chmodSync(path.join(dir, ".git/hooks/pre-commit"), 0o644);
  }
  touchTree(r.u);
  const e = await refusal(r.u.finishTree(FROM, LABEL, "jig upgrade: 1 placed, 0 kept"));
  assert.equal(e.code, "commit-refused");
  has(e.message, "not committed: git refused the commit in Jig's tree: ");
  assert.equal(r.u.redo, false);
  assert.equal(r.u.d.outcome, "incomplete");
  await r.u.closeTree();
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was left behind");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.equal(branchOf(dir), "main");
  assert.equal(git(dir, "status", "--porcelain").split("\n").filter((l) => l !== "" && !l.startsWith("??")).length, 0);
}

test("a commit refused with no hook to blame stays commit-refused, naming git's refusal in Jig's tree, and leaves nothing behind", async (t) => {
  await refusedCommit(t);
});

const posixHook = { skip: process.platform === "win32" ? "Windows has no executable bit: Git for Windows runs a hook that starts with #!, so the hook is one to blame there" : false };

test("a pre-commit hook that cannot be run is no hook to blame: the refused commit stays commit-refused and leaves nothing behind", posixHook, async (t) => {
  await refusedCommit(t, "#!/bin/sh\nexit 0\n");
});

const winHook = { skip: process.platform === "win32" ? false : "the Windows counterpart of the case above: there a hook is one git cannot start when it has no #! line" };

test("on Windows, a pre-commit file with no #! line is no hook to blame: the refused commit stays commit-refused and leaves nothing behind", winHook, async (t) => {
  await refusedCommit(t, "exit 0\n");
});

test("an install that changes nothing in Jig's tree leaves nothing: no branch here or on origin, and from a task branch it names the base to merge", async (t) => {
  const { dir, remote, gh, r } = await begun(t);
  await r.u.finishTree(FROM, LABEL, "jig upgrade: 0 placed, 1 kept");
  has(r.out(), "upgrade: nothing changed");
  lacks(r.out(), "shipping at");
  lacks(r.out(), "next:");
  assert.equal(r.u.d.outcome, "nothing-to-do");
  assert.equal(r.u.ctx.root, dir, "the run is back in the checkout");
  await r.u.closeTree();
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was cut here");
  assert.equal(git(remote, "branch", "--list", "jig/upgrade-*").trim(), "", "a branch reached origin");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });

  // The same from a task branch: the base is named to merge in.
  git(dir, "checkout", "-q", "-b", "task/behind");
  const again = upgradeRun(dir, { gh });
  again.u.effective();
  await again.u.treeBegin(LABEL, LABEL);
  await again.u.finishTree(FROM, LABEL, "jig upgrade: 0 placed, 1 kept");
  has(again.out(), "upgrade: nothing changed");
  has(again.out(), "next: main already has this version");
  has(again.out(), "git merge main");
  await again.u.closeTree();
  assert.equal(branchOf(dir), "task/behind");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});
