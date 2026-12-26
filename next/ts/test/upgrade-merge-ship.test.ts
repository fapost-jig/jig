// What an upgrade does with the pull request it opens when `upgrade.merge` says Jig merges it (core/install/upgrade.ts `shipBranch`,
// `recordMerged`, `moveBase`, `treeNext`; convention-test-layers, layer 2): the branch is pushed, the pull request opened, the merge
// made for the commit that was shipped, the branch let go here and on origin, the base here moved, the merge put into the forge cache
// at once, and at `agent.git: none` the merge is still asked for, since `upgrade.merge`, not `agent.git`, says who merges. The branch is
// made by hand (`shipping`), as the commit of a run in Jig's tree leaves it; the forge is the fake `gh` that merges (`mergingGh`).
// Moved from upgrade-merge.test.ts; adr-20261117-an-upgrade-is-built-in-jigs-own-tree-and-merges-itself,
// adr-20261007-a-merged-branch-leaves-with-its-work.

import assert from "node:assert/strict";
import { test } from "node:test";
import { has, lacks } from "./promote-kit.ts";
import { BRANCH, LABEL, PR, branchOf, cache, esc, hasRef, merging, read, shipping, treeGone } from "./upgrade-kit.ts";
import { git } from "./kit.ts";

test("an upgrade at agent.git pr merges itself, and the merge is in the forge cache at once", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  const { r, msg } = await shipping(dir, { gh });
  const before = git(dir, "rev-parse", "main");
  const tip = git(dir, "rev-parse", `refs/heads/${BRANCH}`).trim();
  await r.u.shipBranch("main", msg);
  const said = r.both();
  assert.match(r.out(), /^upgrade: shipping at merge \(upgrade\.merge\)$/m);
  assert.match(said, new RegExp(`merged ${esc(PR)}`));
  assert.match(said, new RegExp(`upgrade: deleted branch ${esc(BRANCH)}$`, "m"));
  assert.match(said, new RegExp(`upgrade: deleted branch ${esc(BRANCH)} on origin`));
  assert.match(said, /upgrade: main here moved to/);
  lacks(said, "back on main");
  assert.equal(r.u.d.merged, true);
  assert.equal(r.u.d.pushed, true);
  assert.equal(r.u.d.url, PR);
  assert.equal(r.u.d.base, "fast-forwarded");
  assert.equal(branchOf(dir), "main");
  assert.ok((gh.merges[0] ?? "").includes(`--match-head-commit ${tip}`), gh.merges.join("\n"));
  assert.equal(git(remote, "rev-parse", "main"), git(dir, "rev-parse", "main"));
  assert.notEqual(git(dir, "rev-parse", "main"), before, "main did not move");
  assert.ok(read(dir, ".ai/manifest").includes(`jig.version: ${LABEL}\n`), "the files of the checkout standing on main did not move with it");
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), false, "the local branch is still here");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), false, "the branch is still on origin");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
  has(cache(dir), BRANCH);
  has(cache(dir), "merged");
});

test("with no agent.git set the merge is still asked for: upgrade.merge, not agent.git, decides who merges", async (t) => {
  const { dir, gh } = merging(t, "none");
  gh.checks = "pending\n";
  const { r, msg } = await shipping(dir, { gh });
  assert.equal(r.u.effLevel, "merge");
  await r.u.shipBranch("main", msg);
  has(r.out(), "upgrade: shipping at merge (upgrade.merge)");
  // The merge was asked for: the checks were read, and they had not finished.
  has(r.both(), "not merged: the checks did not finish within 0 minutes");
  assert.ok(gh.forge.calls.some((c) => c.startsWith("gh pr checks")), gh.forge.calls.join("\n"));
  assert.equal(r.u.d.mergeBy, "agent");
  assert.equal(r.u.d.notMergedCode, "ci-pending");
});
