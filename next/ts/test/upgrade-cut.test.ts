// The branch of a run of `jig upgrade` in the checkout and the commit it ends in (core/install/upgrade.ts `openBranch`,
// `finish`, `manualSteps`): one branch for everything, a base that is nowhere, a branch name that cannot be made, an earlier
// upgrade the forge squashed, and the manual steps an old install is told.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { paths } from "../src/core/os/paths.ts";
import { configSet, has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, LABEL, backdate, branchOf, hasRef, listed, refusal, tiny, touchTree, upgradeRun } from "./upgrade-kit.ts";
import { commitAll, git } from "./kit.ts";

const github = tiny("github");

test("with one branch for everything the commit is on the current branch, nothing is pushed, and it names the manual steps", async (t) => {
  const dir = github(t);
  backdate(dir, "0.15.1");
  configSet(dir, "git.branch_per_task", "false");
  localSet(dir, "agent.git", "pr");
  commitAll(dir, "one branch");
  const origin = git(path.join(dir, "origin.git"), "rev-parse", "main");
  const r = upgradeRun(paths.fromOs(dir));
  r.u.effective();
  await r.u.openBranch(LABEL, LABEL);
  assert.equal(r.u.branch, "");
  touchTree(r.u);

  await r.u.finish("0.15.1", LABEL, "summary");

  assert.equal(r.u.d.outcome, "upgraded", r.both());
  assert.equal(branchOf(dir), "main");
  assert.equal(listed(dir, "jig/*"), "");
  assert.equal(git(path.join(dir, "origin.git"), "rev-parse", "main"), origin);
  lacks(r.both(), "pushed");
  const body = git(dir, "log", "-1", "--format=%B");
  has(body, ` -> ${LABEL}`);
  has(body, "Run the jig-init skill");
  has(body, "Install the tools your project's checks need");
  has(body, "jig verify");
  assert.equal(fs.existsSync(path.join(dir, ".ai/runtime/upgrade/message")), true);
});

test("the manual steps are asked of an install older than 0.16.0 only", async (t) => {
  const u = upgradeRun(paths.fromOs(github(t))).u;
  const old = (await u.manualSteps("0.15.1")).join("\n");
  has(old, "Run the jig-init skill");
  has(old, "Install the tools your project's checks need");
  const newer = (await u.manualSteps("0.16.0")).join("\n");
  lacks(newer, "jig-init skill");
  lacks(newer, "Install the tools");
});

test("a base branch that is nowhere is refused, naming it", async (t) => {
  const dir = github(t);
  configSet(dir, "git.base_branch", "trunk");
  const e = await refusal(upgradeRun(paths.fromOs(dir)).u.openBranch(LABEL, LABEL));
  has(e.message, "no branch trunk here or on origin");
  has(e.message, "Nothing was changed");
  assert.equal(branchOf(dir), "main");
});

test("a branch name that another ref blocks says nothing was changed", async (t) => {
  const dir = github(t);
  git(dir, "branch", `${BRANCH}/blocker`);
  const e = await refusal(upgradeRun(paths.fromOs(dir)).u.openBranch(LABEL, LABEL));
  has(e.message, "could not create branch");
  has(e.message, "nothing was changed");
  assert.equal(branchOf(dir), "main");
});

test("a branch the forge squashed is no ancestor of the base, whose manifest says it landed, so the next name is cut", async (t) => {
  const dir = github(t);
  git(dir, "checkout", "-q", "-b", BRANCH);
  git(dir, "commit", "-q", "--allow-empty", "-m", "the upgrade, as its branch had it");
  git(dir, "checkout", "-q", "main");
  backdate(dir, LABEL);
  git(dir, "push", "-q", "origin", "main");
  const r = upgradeRun(paths.fromOs(dir));

  await r.u.openBranch(LABEL, LABEL);

  lacks(r.both(), "has not been merged");
  has(r.out(), `working on branch ${BRANCH}-2`);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}-2`), true);
});
