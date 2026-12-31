// A commit of an upgrade branch that origin does not have is never published by a repeat (core/install/upgrade.ts
// `judgeTips`; convention-test-layers, layer 2): ahead, only here or diverged is refused with the git command for the case.
// adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself, amendment of 2026-12-31.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has } from "./promote-kit.ts";
import { BRANCH, branchOn, carry, merging, personCommit } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

const tips = (dir: string, remote: string): [string, string] => [git(dir, "rev-parse", BRANCH).trim(), git(remote, "rev-parse", BRANCH).trim()];

test("a commit that is not on origin is never published: ahead of origin, or only here, is refused with the push to run", async (t) => {
  const ahead = merging(t, "merge");
  branchOn(ahead.dir, BRANCH);
  const mine = personCommit(ahead.dir, BRANCH, { where: "local" });
  const before = tips(ahead.dir, ahead.remote);
  const a = await carry(ahead.dir, { gh: ahead.gh });
  assert.equal(a.refusal?.code, "branch-has-other-commits");
  has(a.refusal?.message ?? "", `git push origin ${BRANCH}`);
  assert.deepEqual(tips(ahead.dir, ahead.remote), before);

  const only = merging(t, "pr");
  branchOn(only.dir, BRANCH, { local: true });
  const kept = personCommit(only.dir, BRANCH, { where: "local" });
  const o = await carry(only.dir, { gh: only.gh, accept: kept });
  assert.equal(o.refusal?.code, "branch-has-other-commits");
  has(o.refusal?.message ?? "", `git push -u origin ${BRANCH}`);
  assert.throws(() => git(only.remote, "rev-parse", "--verify", `refs/heads/${BRANCH}`), "the branch was published");
  assert.equal(git(ahead.dir, "rev-parse", BRANCH).trim(), mine);
});

test("diverged tips are refused with the commands that join them and rewrite nothing", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  branchOn(dir, BRANCH);
  const base = git(dir, "rev-parse", BRANCH).trim();
  personCommit(dir, BRANCH, { where: "origin", files: { "theirs.txt": "theirs\n" } });
  git(dir, "update-ref", `refs/heads/${BRANCH}`, base);
  personCommit(dir, BRANCH, { where: "local" });
  const before = tips(dir, remote);
  const d = await carry(dir, { gh });
  assert.equal(d.refusal?.code, "branch-has-other-commits");
  has(d.refusal?.message ?? "", `git pull --no-rebase origin ${BRANCH}`);
  assert.deepEqual(tips(dir, remote), before);

  assert.equal(gh.merges.length, 0);
});
