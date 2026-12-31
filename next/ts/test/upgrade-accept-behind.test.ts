// An upgrade branch behind origin's (core/install/upgrade.ts `judgeTips`; convention-test-layers, layer 2), as after a fix made
// in the forge's editor: refused with the fast-forward to run, in this checkout or in the worktree that has the branch, and
// accepted after it.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { has } from "./promote-kit.ts";
import { BRANCH, addWorktree, branchOn, carry, merging, personCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const tips = (dir: string, remote: string): [string, string] => [git(dir, "rev-parse", BRANCH).trim(), git(remote, "rev-parse", BRANCH).trim()];

test("a branch behind origin's is refused with the fast-forward to run, and after it the accept goes through", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  gh.checks = "pending\n";
  branchOn(dir, BRANCH);
  const theirs = personCommit(dir, BRANCH, { where: "origin" });
  const before = tips(dir, remote);
  const first = await carry(dir, { gh, accept: theirs });
  assert.equal(first.refusal?.code, "branch-has-other-commits");
  has(first.refusal?.message ?? "", `git fetch origin ${BRANCH}:${BRANCH}`);
  has(first.refusal?.message ?? "", theirs.slice(0, 12));
  assert.deepEqual(tips(dir, remote), before, "a tip moved");

  const wt = addWorktree(t, dir, BRANCH);
  has((await carry(dir, { gh })).refusal?.message ?? "", `git -C ${paths.fromOs(wt)} pull --ff-only origin ${BRANCH}`);

  git(wt, "pull", "-q", "--ff-only", "origin", BRANCH);
  const then = await carry(dir, { gh, accept: theirs });
  assert.equal(then.refusal, undefined, then.refusal?.message);
  assert.equal(then.run.u.d.pushed, true);
});
