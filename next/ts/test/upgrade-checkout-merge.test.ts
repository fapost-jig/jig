// The ship of an upgrade built in the checkout (core/install/upgrade.ts `shipFromCheckout`, `stepBack`; convention-test-layers, layer 2): at
// `agent.git: merge` the pull request is merged there, unless `upgrade.merge` says human, and then it is only opened and the checkout goes
// back where it was. The install is a change in the manifest (`touchTree`); the forge is the fake `gh` that merges (`mergingGh`). Moved from
// upgrade-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, PR, branchOf, esc, hasRef, merging, touchTree, upgradeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

/** A run in the checkout with its branch cut and the install's change made: what `finish` starts from. */
async function inCheckout(t: TestCtx, level: string, merge?: string): Promise<ReturnType<typeof merging> & { r: ReturnType<typeof upgradeRun> }> {
  const m = merging(t, level);
  if (merge !== undefined) localSet(m.dir, "upgrade.merge", merge);
  const r = upgradeRun(m.dir, { gh: m.gh });
  r.u.effective();
  await r.u.openBranch(LABEL, LABEL);
  touchTree(r.u);
  return { ...m, r };
}

test("at agent.git merge the pull request is merged in the checkout, and the checkout is sent back", async (t) => {
  const { dir, remote, gh, r } = await inCheckout(t, "merge");
  await r.u.finish(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  assert.equal(r.u.d.level, "merge");
  assert.equal(r.u.d.levelKey, "agent.git");
  assert.equal(r.u.d.merged, true);
  assert.equal(r.u.d.mergeBy, "agent");
  has(r.both(), `merged ${PR}`);
  assert.equal(gh.merges.length, 1);
  assert.equal(git(remote, "rev-parse", "main").trim(), r.u.d.commit, "origin's main is not the commit that was merged");
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "a merged upgrade left its branch behind");
  assert.equal(branchOf(dir), "main", "the checkout was left on a branch that was merged");
});

test("at upgrade.merge human the pull request is only opened, and the checkout goes back to where it started", async (t) => {
  const { dir, remote, gh, r } = await inCheckout(t, "merge", "human");
  await r.u.finish(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  assert.equal(r.u.d.mergeBy, "human");
  assert.equal(r.u.d.merged, false);
  assert.equal(r.u.d.pushed, true);
  assert.equal(r.u.d.url, PR);
  lacks(r.both(), "merged https://");
  has(r.out(), `upgrade: back on main; the upgrade waits on branch ${BRANCH}`);
  assert.match(r.out(), new RegExp(`next: this upgrade is on branch ${esc(BRANCH)}; once it is merged into main`));
  assert.equal(gh.merges.length, 0);
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true);
  assert.equal(branchOf(dir), "main");
  assert.equal(r.u.backOn, "main");
});
