// What an accepted upgrade branch ships (core/install/upgrade.ts `judgeTips`, `shipBranch`, `treeNext`; convention-test-layers,
// layer 2): the accepted commit is what is merged, with the title of Jig's commit, and a branch that is checked out stays.
// The forge is the fake `gh` of the kit.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, branchOf, branchOn, carry, hasRef, merging, personCommit, refusal, upgradeCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("with the tip's sha and green checks the branch is merged at that commit, and the pull request keeps Jig's title", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const tip = personCommit(dir, BRANCH, { message: "ignore the bundle", files: { "AGENTS.md": "# mine\n" } });
  const { run, refusal } = await carry(dir, { gh, accept: tip });
  assert.equal(refusal, undefined, refusal?.message);
  assert.equal(run.u.d.merged, true);
  has(run.out(), "as accepted");
  has(gh.merges[0] ?? "", `--match-head-commit ${tip}`);
  assert.equal(git(remote, "rev-parse", "main").trim(), tip);
  has(gh.forge.calls.find((c) => c.startsWith("gh pr create")) ?? "", `--title ${upgradeCommit().message}`);
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false);
});

test("standing on the branch, the merge keeps it here and on origin, and the words say so and how to remove it", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  gh.methods = "false true false";
  branchOn(dir, BRANCH);
  const tip = personCommit(dir, BRANCH);
  git(dir, "checkout", "-q", BRANCH);
  const { run, refusal } = await carry(dir, { gh, accept: tip });
  assert.equal(refusal, undefined, refusal?.message);
  assert.equal(run.u.d.merged, true);
  // A squash merge: main holds the person's fix, not their commit.
  assert.equal(git(remote, "show", "main:mine.txt"), "mine\n");
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(git(dir, "rev-parse", BRANCH).trim(), tip);
  assert.equal(git(remote, "rev-parse", BRANCH).trim(), tip);
  has(run.out(), `git push origin --delete ${BRANCH}`);
  lacks(run.out(), "an older upgrade branch");
});
