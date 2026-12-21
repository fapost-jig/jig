// A repeat of an upgrade that waits unmerged on its branch (core/install/upgrade.ts `treeBegin` → `judgeBranch` → `unmerged` →
// `shipBranch`; convention-test-layers, layer 2): the branch is found here or only on origin and carried on under the same name, and
// the merge is asked for the commit that was shipped. The forge is the fake `gh` that merges (`mergingGh`).
// Moved from upgrade-merge.test.ts; adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, LABEL, PR, branchOn, hasRef, listed, merging, refusal, treeGone, upgradeRun } from "./upgrade-kit.ts";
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

test("a repeat carries an unmerged upgrade on: the branch is found here, the merge is asked for the commit that was shipped", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const tip = git(dir, "rev-parse", `refs/heads/${BRANCH}`).trim();
  const { run } = await carry(dir, { gh });
  has(run.both(), `the upgrade to ${LABEL} is already on branch ${BRANCH}; carrying it on`);
  has(run.both(), `merged ${PR}`);
  assert.equal(run.u.d.merged, true);
  assert.ok((gh.merges[0] ?? "").includes(`--match-head-commit ${tip}`), gh.merges.join("\n"));
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "the branch is still on origin");
  assert.equal(git(remote, "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.equal(run.u.d.commit, tip);
});

test("a second clone reads origin's branch names: the upgrade a first clone left unmerged is carried on there, under the same name", async (t) => {
  const { dir, gh } = merging(t, "pr");
  gh.checks = "pending\n";
  // The branch is on origin and not here: the first clone pushed it and this one has never heard of it.
  branchOn(dir, BRANCH);
  git(dir, "branch", "-q", "-D", BRANCH);
  // Only origin knows the branch: this clone's own record of it is gone too, so only `ls-remote` can tell.
  git(dir, "update-ref", "-d", `refs/remotes/origin/${BRANCH}`);
  assert.equal(listed(dir, "jig/upgrade-*"), "");
  assert.equal(hasRef(dir, `refs/remotes/origin/${BRANCH}`), false);
  const { run } = await carry(dir, { gh });
  has(run.both(), `is already on branch ${BRANCH}; carrying it on`);
  has(run.both(), "not merged: the checks did not finish within 0 minutes");
  assert.equal(listed(dir, `${BRANCH}-*`), "", "a second name was cut");
  assert.equal(listed(dir, BRANCH), BRANCH, "the branch is here again, under the name origin has it");
  assert.equal(run.u.branch, BRANCH);
});
