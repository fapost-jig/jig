// A round answers to the project's git flow as an ordinary task does before anything is committed: a flow with a fault, or another
// than the base branch has now, refuses; the pull request that turns the staging flow on is no promotion (task
// review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, readFile, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { PR, configSet, landBase, localSet } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";
import type { ShipResult } from "./ship-kit.ts";

const direct = landBase("direct");
const staging = landBase("unshipped");

const commitConfig = (dir: string): void => {
  git(dir, "commit", "-q", "-m", "config", "--", ".ai/config.yaml");
};

/** origin's main gets the staging flow after the branch was cut. */
function baseTurnsStaging(dir: string): void {
  const text = readFile(dir, ".ai/config.yaml");
  git(dir, "worktree", "add", "-q", "--detach", `${dir}.worktrees/flow`, "origin/main");
  const tree = `${dir}.worktrees/flow`;
  writeFile(tree, ".ai/config.yaml", `${text}git.flow: staging\ngit.staging_branch: staging\n`);
  commitConfig(tree);
  git(tree, "push", "-q", "origin", "HEAD:refs/heads/main", "HEAD:refs/heads/staging");
}

async function shipAtMerge(t: TestCtx, dir: string, into: string): Promise<{ r: ShipResult; merged: string | undefined; moved: boolean }> {
  localSet(dir, "agent.git", "merge");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  openInto(run.stub, into);
  const r = await run.ship();
  return { r, merged: run.stub.mergeArgv, moved: headOf(dir) !== before };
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

test("a round on the pull request that turns the staging flow on ships as on the direct flow", async (t) => {
  const dir = await direct(t);
  for (const [k, v] of [["git.flow", "staging"], ["git.staging_branch", "staging"], ["git.promote_merge", "auto"]] as const) configSet(dir, k, v);
  commitConfig(dir);
  round(dir, "main");
  const { r, merged } = await shipAtMerge(t, dir, "main");
  assert.equal(r.rc, 0, r.all);
  has(merged ?? "", PR);
});

test("a round whose branch changes the flow is still not merged into the staging branch the base names", async (t) => {
  for (const [key, value] of [["git.flow", "direct"], ["git.staging_branch", "stage2"]] as const) {
    const dir = await staging(t);
    configSet(dir, key, value);
    commitConfig(dir);
    round(dir, "staging");
    const { r, merged } = await shipAtMerge(t, dir, "staging");
    assert.equal(r.rc, 0, r.all);
    has(r.out, "not merged: the pull request goes into the staging branch staging");
    assert.equal(merged, undefined);
  }
});
