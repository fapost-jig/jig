// A repeat does not send what is not Jig's (core/install/upgrade.ts `treeBegin` → `judgeBranch` → `unmerged`; convention-test-layers,
// layer 2): a branch with a commit of a person on it is never pushed or merged, here or only on origin, whatever the commit's
// subject; at the person's own `agent.git: merge` the grant is there. The forge is the fake `gh` that merges (`mergingGh`).
// Moved from upgrade-merge.test.ts; adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LABEL, branchOn, hasRef, listed, merging, refusal, treeGone, upgradeRun } from "./upgrade-kit.ts";
import type { RunOpts } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

/** An upgrade carried on by a run whose forge is `gh`: the refusal or the answer, the run, and that it gave the tree and the lock back. */
async function carry(dir: string, o: RunOpts): Promise<{ run: ReturnType<typeof upgradeRun>; refusal?: { code: string; message: string } }> {
  const run = upgradeRun(dir, o);
  run.u.effective();
  try {
    await run.u.treeBegin(LABEL, LABEL);
  } catch (e) {
    await run.u.closeTree();
    assert.deepEqual(treeGone(dir), { tree: false, lock: false });
    return { run, refusal: await refusal(Promise.reject(e)) };
  }
  await run.u.closeTree();
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  return { run };
}

test("a repeat does not send what is not Jig's: a commit of a person is never pushed, here or only on origin, whatever its subject", async (t) => {
  // A commit of a person on the upgrade's branch, here only.
  const mine = merging(t, "pr");
  branchOn(mine.dir, BRANCH, { message: "my own work", files: { "mine.txt": "mine\n" }, local: true });
  const here = await carry(mine.dir, { gh: mine.gh });
  assert.equal(here.refusal?.code, "branch-has-other-commits");
  has(here.refusal?.message ?? "", `${BRANCH} carries commits Jig did not write`);
  assert.equal(mine.gh.merges.length, 0);
  assert.equal(hasRef(mine.remote, `refs/heads/${BRANCH}`), false, "a commit that is not Jig's was pushed");

  // A commit whose subject imitates Jig's, already on origin, is judged by who wrote it, not by its subject or where it is.
  const forged = merging(t, "pr");
  branchOn(forged.dir, BRANCH, { message: `Upgrade Jig 0.1.0 -> ${LABEL}`, files: { "mine.txt": "mine\n" } });
  const j = await carry(forged.dir, { gh: forged.gh });
  assert.equal(j.refusal?.code, "branch-has-other-commits");
  assert.equal(forged.gh.merges.length, 0);

  // A branch that is only on origin is refused the same way, and no local branch is made from it.
  const only = merging(t, "pr");
  branchOn(only.dir, BRANCH, { message: "my own work", files: { "mine.txt": "mine\n" } });
  git(only.dir, "branch", "-q", "-D", BRANCH);
  const o = await carry(only.dir, { gh: only.gh });
  assert.equal(o.refusal?.code, "branch-has-other-commits");
  assert.equal(listed(only.dir, "jig/upgrade-*"), "", "a local branch was made from origin's");
  assert.equal(only.gh.merges.length, 0);
});

test("at the person's own agent.git merge a branch with commits of theirs is sent and merged: the grant is there", async (t) => {
  const { dir, remote, gh } = merging(t, "merge");
  gh.checks = "pending\n";
  branchOn(dir, BRANCH, { message: "my own work", files: { "mine.txt": "mine\n" }, local: true });
  const { run, refusal } = await carry(dir, { gh });
  assert.equal(refusal, undefined);
  lacks(run.both(), "carries commits Jig did not write");
  assert.equal(run.u.d.pushed, true, "the branch was not sent");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "the branch did not reach origin");
  has(run.both(), "not merged: the checks did not finish within 0 minutes");
});
