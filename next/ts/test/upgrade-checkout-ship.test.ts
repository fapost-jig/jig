// The commit and the ship of an upgrade built in the checkout (core/install/upgrade.ts `finish`, `shipFromCheckout`, `stepBack`;
// convention-test-layers, layer 2): at `agent.git: none` the change is left staged, nothing is pushed or merged; a pre-commit hook that
// refuses in the checkout too fails the run and leaves the branch; an install that changes nothing takes its branch back; at `agent.git: merge` the pull request is merged there, unless
// `upgrade.merge` says human, and then it is only opened and the checkout goes back where it was. The install is a change in the
// manifest (`touchTree`); the forge is the fake `gh` that merges (`mergingGh`). Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonData } from "../src/core/install/upgrade.ts";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, branchOf, hasRef, merging, preCommitHook, refusal, touchTree, upgradeRun } from "./upgrade-kit.ts";
import type { RunOpts } from "./upgrade-kit.ts";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

/** A run in the checkout with its branch cut and the install's change made: what `finish` starts from. */
async function inCheckout(t: TestCtx, level: string, o: RunOpts = {}, merge?: string): Promise<ReturnType<typeof merging> & { r: ReturnType<typeof upgradeRun> }> {
  const m = merging(t, level);
  if (merge !== undefined) localSet(m.dir, "upgrade.merge", merge);
  const r = upgradeRun(m.dir, { gh: m.gh, ...o });
  r.u.effective();
  await r.u.openBranch(LABEL, LABEL);
  touchTree(r.u);
  return { ...m, r };
}

test("at agent.git none the upgrade is left staged: not committed, not pushed, not merged", async (t) => {
  const { dir, remote, gh, r } = await inCheckout(t, "none");
  await r.u.finish(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  assert.equal(r.u.d.outcome, "staged");
  assert.equal(r.u.d.level, "none");
  assert.equal(r.u.d.levelKey, "agent.git");
  assert.equal(r.u.d.pushed, false);
  assert.equal(r.u.d.merged, false);
  has(r.out(), "upgrade: the change is staged; commit it with `git commit -F .ai/runtime/upgrade/message`");
  assert.equal(branchOf(dir), BRANCH);
  assert.notEqual(git(dir, "diff", "--cached", "--name-only"), "", "the upgrade was not left staged");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "the branch was pushed");
  assert.equal(gh.merges.length, 0);
  const json = jsonData(r.u.d, r.u.branch);
  has(json, '"outcome":"staged"');
  has(json, '"pushed":false,"pull_request":null,"merged":false');
});

test("an install that changes nothing in the checkout takes the branch back: it is deleted, and from a task branch the base is named to merge", async (t) => {
  const { dir, gh } = merging(t, "pr");
  const r = upgradeRun(dir, { gh });
  r.u.effective();
  await r.u.openBranch(LABEL, LABEL);
  assert.equal(branchOf(dir), BRANCH);
  await r.u.finish(FROM, LABEL, "jig upgrade: 0 placed, 1 kept");
  assert.equal(r.u.d.outcome, "nothing-to-do");
  has(r.out(), "upgrade: nothing changed; back on main");
  lacks(r.out(), "next:");
  assert.equal(branchOf(dir), "main");
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the branch was left behind");

  git(dir, "checkout", "-q", "-b", "task/behind");
  const again = upgradeRun(dir, { gh });
  again.u.effective();
  await again.u.openBranch(LABEL, LABEL);
  await again.u.finish(FROM, LABEL, "jig upgrade: 0 placed, 1 kept");
  has(again.out(), "upgrade: nothing changed; back on task/behind");
  has(again.out(), "next: main already has this version; if task/behind still asks for an upgrade, bring it in with `git merge main`");
  assert.equal(branchOf(dir), "task/behind");
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the branch was left behind");
});

test("a hook that refuses in the checkout too fails the run and leaves the branch", async (t) => {
  const { dir, gh, r } = await inCheckout(t, "pr");
  preCommitHook(dir, 'echo "hook says no" >&2\nexit 1');
  const e = await refusal(r.u.finish(FROM, LABEL, "jig upgrade: 1 placed, 0 kept"));
  assert.equal(e.code, "failed");
  has(e.message, "git commit failed");
  has(r.err(), "hook says no");
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(gh.merges.length, 0);
});
