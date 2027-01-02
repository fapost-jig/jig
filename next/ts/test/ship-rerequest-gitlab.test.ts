// `jig task ship --reviewer` on a GitLab merge request already open (convention-test-layers, layer 2): `mr update` sets the list
// of reviewers, so somebody new to it is asked, and of somebody already on it the ship claims nothing, says where a person asks
// again, and does not land on an approval given before.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MR, configSet, landBase } from "./land-kit.ts";
import { git } from "./kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const unshipped = landBase("unshipped");

test("GitLab: a new reviewer is asked; one already on the merge request is named with the way to ask again, and nothing lands", async (t) => {
  const dir = await unshipped(t);
  configSet(dir, "forge", "gitlab");
  git(dir, "add", ".ai/config.yaml");
  const run = shipRun(t, dir);
  run.stub.glabExisting = JSON.stringify([{ iid: 99, web_url: MR, target_branch: "staging" }]);
  run.stub.reviewers = '[{"id":2,"username":"alice"}]';
  run.stub.approvals = '{"approvals_left":0,"approved_by":[{"user":{"id":2,"username":"alice"}}]}';
  const r = await run.ship("--reviewer", "alice", "--reviewer", "bob");
  assert.equal(r.rc, 0, r.all);
  assert.equal(run.stub.glabUpdateArgv, "99\n--reviewer\n+alice\n--reviewer\n+bob\n");
  has(r.out, "task ship: review requested from bob on the pull request already open");
  lacks(r.out, "requested from alice");
  has(r.out, "already on the merge request as reviewers: alice; GitLab does not ask them again");
  has(r.out, "/request_review @alice");
  has(r.out, "not landed: the review asked of alice is not known to have reached them");
  assert.equal(run.stub.glabMergeArgv, undefined);
});
