// A round answers to the project's git flow as an ordinary task does before anything is committed: a flow with a fault, or another
// than the base branch has now, refuses (task review-round-on-open-pr; layer 2). A branch that changes the flow itself:
// ship-adopted-flow-change.test.ts and ship-adopted-flow-staging.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, readFile, writeFile } from "./kit.ts";
import { configSet, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { commitConfig, round, shipAtMerge } from "./ship-adopted-kit.ts";

const direct = landBase("direct");
const staging = landBase("unshipped");

/** origin's main gets the staging flow after the branch was cut. */
function baseTurnsStaging(dir: string): void {
  const text = readFile(dir, ".ai/config.yaml");
  git(dir, "worktree", "add", "-q", "--detach", `${dir}.worktrees/flow`, "origin/main");
  const tree = `${dir}.worktrees/flow`;
  writeFile(tree, ".ai/config.yaml", `${text}git.flow: staging\ngit.staging_branch: staging\n`);
  commitConfig(tree);
  git(tree, "push", "-q", "origin", "HEAD:refs/heads/main", "HEAD:refs/heads/staging");
}

test("a base that went over to the staging flow since the branch was cut refuses the round, into main and into staging", async (t) => {
  for (const into of ["main", "staging"]) {
    const dir = await direct(t);
    round(dir, into);
    baseTurnsStaging(dir);
    const { r, merged, moved } = await shipAtMerge(t, dir, into);
    assert.equal(r.rc, 1, r.all);
    has(r.all, "the git flow here is not the one main has");
    assert.equal(merged, undefined);
    assert.equal(moved, false);
  }
});

test("a flow with a fault refuses the round", async (t) => {
  const dir = await staging(t);
  configSet(dir, "git.staging_review", "bogus");
  commitConfig(dir);
  round(dir, "main");
  const { r, merged, moved } = await shipAtMerge(t, dir, "main");
  assert.equal(r.rc, 1, r.all);
  has(r.all, "git.staging_review: 'bogus'");
  assert.equal(merged, undefined);
  assert.equal(moved, false);
});
