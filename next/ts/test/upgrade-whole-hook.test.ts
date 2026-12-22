// The whole `jig upgrade` of a project whose pre-commit hook needs its installed dependencies (core/install/upgrade.ts `run` over
// `install`, `finishTree`, `fallBack`; convention-test-layers, layer 2), run once through `cmdUpgrade`: the hook refuses the commit in
// Jig's tree, which has none of them, so the run is redone in the checkout, where the install is placed again and committed on a
// branch cut there; the hook's own words are not said again and the data of the run names the fall-back. The phases are tested alone
// in upgrade-finish-hook.test.ts; this is the join between them. Moved from upgrade-merge.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { has, lacks, localSet } from "./promote-kit.ts";
import { WHOLE_BRANCH, listed, mergingGh, needsDependencies, said, treeGone, wholeOnce, wholeRun } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("a pre-commit hook that refuses in Jig's tree sends the upgrade to the checkout, where the project's dependencies are, and the hook's own words are not repeated", async (t) => {
  const { dir, src } = await wholeOnce(t);
  const gh = mergingGh(dir, path.join(dir, "origin.git"));
  localSet(dir, "upgrade.merge", "human");
  const head = git(dir, "rev-parse", "HEAD");
  needsDependencies(dir);

  const r = await wholeRun(dir, ["--from", src], { gh });
  assert.equal(r.refused, undefined, said(r));
  has(
    said(r),
    "note: the project's pre-commit hook refused the commit in Jig's tree, which has none of the project's installed dependencies; the upgrade works in your checkout instead, where it has them",
  );
  lacks(said(r), "lint needs the project dependencies");
  const data = r.data ?? "";
  has(data, '"path":"checkout","ignored":[],"fell_back":"pre-commit-hook"');
  has(data, `"branch":"${WHOLE_BRANCH}"`);
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  assert.doesNotMatch(git(dir, "worktree", "list"), /jig\/tree/);
  assert.notEqual(head, git(dir, "rev-parse", WHOLE_BRANCH).trim(), "nothing was committed on the branch");
  assert.equal(git(dir, "log", "-1", "--format=%s", WHOLE_BRANCH).slice(0, 11), "Upgrade Jig");
  assert.equal(git(dir, "status", "--porcelain").split("\n").filter((l) => l !== "" && !l.startsWith("??")).length, 0);
  assert.equal(listed(dir, "jig/upgrade-*"), WHOLE_BRANCH);
  assert.equal(gh.merges.length, 0, "a human's merge was made");
});
