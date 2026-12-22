// An upgrade the merge of which is not made (core/install/upgrade.ts `shipBranch`, `notMergedReason`; convention-test-layers, layer 2):
// a check that failed, no checks at all, and checks that did not finish leave the pull request open with the reason said, in the
// run's data, and in the forge cache; the branch stays here and on origin, and the run says how to carry it on. The branch is
// made by hand (`shipping`); the forge is the fake `gh` that merges (`mergingGh`), its checks set by the test. Moved from
// upgrade-merge.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonData } from "../src/core/install/upgrade.ts";
import { has } from "./promote-kit.ts";
import { BRANCH, cache, hasRef, merging, shipping, treeGone } from "./upgrade-kit.ts";

test("an upgrade whose check failed is not merged: it says why, keeps its pull request open and its branch", async (t) => {
  const { dir, remote, gh } = merging(t, "pr");
  gh.checks = "fail\n";
  const { r, msg } = await shipping(dir, { gh });
  await r.u.shipBranch("main", msg);
  has(r.both(), "not merged: a check failed");
  has(r.both(), "Run `jig upgrade` again to carry it on");
  assert.equal(r.u.d.merged, false);
  assert.equal(r.u.d.notMergedCode, "ci-red");
  assert.equal(r.u.d.notMergedReason, "a check failed");
  const json = jsonData(r.u.d, r.u.branch);
  has(json, '"merged":false');
  has(json, '"not_merged":{"code":"ci-red","reason":"a check failed"}');
  has(json, '"merge_by":"agent"');
  has(json, '"level_key":"upgrade.merge"');
  has(json, '"base":null');
  assert.match(cache(dir), /open/);
  assert.equal(gh.merges.length, 0);
  assert.equal(hasRef(dir, `refs/heads/${BRANCH}`), true, "the local branch was deleted");
  assert.equal(hasRef(remote, `refs/heads/${BRANCH}`), true, "the branch on origin was deleted");
  assert.deepEqual(treeGone(dir), { tree: false, lock: false });
});

test("checks that run none are not a pass; checks that did not finish within the wait say so", async (t) => {
  const none = merging(t, "pr");
  none.gh.checks = "";
  const a = await shipping(none.dir, { gh: none.gh });
  await a.r.u.shipBranch("main", a.msg);
  assert.equal(a.r.u.d.notMergedCode, "ci-none");
  has(jsonData(a.r.u.d, a.r.u.branch), '"code":"ci-none"');
  assert.equal(none.gh.merges.length, 0);

  const pending = merging(t, "pr");
  pending.gh.checks = "pending\n";
  const b = await shipping(pending.dir, { gh: pending.gh });
  await b.r.u.shipBranch("main", b.msg);
  has(b.r.both(), "not merged: the checks did not finish within 0 minutes");
  assert.equal(b.r.u.d.notMergedCode, "ci-pending");
  assert.equal(pending.gh.merges.length, 0);
});
