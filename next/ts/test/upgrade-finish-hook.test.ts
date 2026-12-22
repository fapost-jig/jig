// A pre-commit hook that refuses the commit in Jig's own tree (core/install/upgrade.ts `finishTree`, `fallBack`; convention-test-layers,
// layer 2): a hook that needs the project's dependencies, which the tree has none of, sets the run to be redone in the checkout,
// where the hook's own words are not said again; a checkout busy with other work stops the fall-back before it starts. The change the
// install would have made in the tree is made by `touchTree`. Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { has, lacks, localSet } from "./promote-kit.ts";
import { BRANCH, FROM, LABEL, branchOf, fakeSource, listed, merging, needsDependencies, preCommitHook, refusal, touchTree, treeGone, upgradeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";
import type { TestCtx } from "./kit.ts";

/** A run begun in Jig's tree of a project whose person merges (`upgrade.merge: human`) and whose agent pushes. */
async function begun(t: TestCtx): Promise<{ dir: string; r: ReturnType<typeof upgradeRun> }> {
  const { dir, gh } = merging(t, "push");
  localSet(dir, "upgrade.merge", "human");
  const r = upgradeRun(dir, { gh });
  r.u.effective();
  await r.u.treeBegin(LABEL, LABEL);
  return { dir, r };
}

test("a pre-commit hook that refuses in Jig's tree sets the run to be redone in the checkout, and the hook's own words are not said", async (t) => {
  const { dir, r } = await begun(t);
  needsDependencies(dir);
  touchTree(r.u);
  await r.u.finishTree(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  assert.equal(r.u.redo, true);
  lacks(r.both(), "lint needs the project dependencies");
  // Nothing was left behind by the refusal: no branch, and the checkout is as it was.
  assert.equal(r.u.branch, "");
  assert.equal(listed(dir, "jig/upgrade-*"), "");
  assert.equal(branchOf(dir), "main");
  await r.u.fallBack(fakeSource(t), LABEL, LABEL, "pre-commit-hook", []);
  has(
    r.out(),
    "note: the project's pre-commit hook refused the commit in Jig's tree, which has none of the project's installed dependencies; the upgrade works in your checkout instead, where it has them",
  );
  lacks(r.both(), "lint needs the project dependencies");
  assert.equal(r.u.d.path, "checkout");
  assert.equal(r.u.d.fellBack, "pre-commit-hook");
  assert.deepEqual(r.u.d.ignored, []);
  assert.equal(r.u.ctx.root, dir, "the run's project is the checkout again");
  assert.equal(r.u.tree, "");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  // The branch is cut in the checkout, from the base.
  has(r.out(), `upgrade: working on branch ${BRANCH}, cut from main`);
  assert.equal(branchOf(dir), BRANCH);
  assert.equal(r.u.created, true);
});

test("a checkout busy with other work stops the fall-back before it starts: nothing is cut, nothing moves", async (t) => {
  const { dir, r } = await begun(t);
  preCommitHook(dir, "exit 1");
  touchTree(r.u);
  await r.u.finishTree(FROM, LABEL, "jig upgrade: 1 placed, 0 kept");
  assert.equal(r.u.redo, true);
  fs.appendFileSync(path.join(dir, ".gitignore"), "work\n");
  const head = git(dir, "rev-parse", "HEAD");
  const e = await refusal(r.u.fallBack(fakeSource(t), LABEL, LABEL, "pre-commit-hook", []));
  assert.equal(e.code, "upgrade-blocked");
  has(e.message, "the working tree has uncommitted changes");
  assert.equal(git(dir, "rev-parse", "HEAD"), head);
  assert.equal(branchOf(dir), "main");
  assert.match(git(dir, "status", "--porcelain"), / M \.gitignore/);
  assert.equal(listed(dir, "jig/upgrade-*"), "", "a branch was left behind");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});

