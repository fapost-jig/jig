// `jig task ship --reviewer` on a pull request already open whose request the forge refuses (convention-test-layers, layer 2):
// the push stands and the ship ends 0, says what failed and how to ask again, and on the staging flow does not land on an
// approval given before the review that was asked for. The direct flow never waits for reviewers, so there the merge goes on.

import assert from "node:assert/strict";
import { test } from "node:test";
import { landBase, rewriteState } from "./land-kit.ts";
import { has, lacks } from "./promote-kit.ts";
import { originHas, shipRun } from "./ship-kit.ts";

const OPEN = "https://github.com/example/example/pull/7";
const unshipped = landBase("unshipped");
const direct = landBase("direct");

test("a refused request does not fail the ship, names the retry and holds the landing", async (t) => {
  const dir = await unshipped(t);
  let run = shipRun(t, dir);
  run.stub.existing = OPEN;
  run.stub.review = "APPROVED|APPROVED|";
  run.stub.editRc = 1;
  let r = await run.ship("--reviewer", "alice", "--reviewer", "bob");
  assert.equal(r.rc, 0, r.all);
  assert.ok(originHas(dir, "task/T-1"), "the push stands");
  has(r.out, "task ship: no review requested from alice, bob: the forge refused: ");
  has(r.out, "GraphQL: Resource not accessible");
  has(r.out, "To ask again: jig task request-review T-1 --reviewer alice --reviewer bob\n");
  has(r.out, "not landed: the review asked of alice, bob is not known to have reached them");
  has(r.out, "jig task land T-1");
  lacks(r.out, "now waits for an answer");
  assert.equal(run.stub.mergeArgv, undefined);

  // While the task's autopilot run is on, `request-review` refuses: the way to ask again is the ship.
  rewriteState(dir, (x) => x.replace(/^(created_at:)/m, "autopilot: on\n$1"));
  run = shipRun(t, dir);
  run.stub.existing = OPEN;
  run.stub.editRc = 1;
  r = await run.ship("--reviewer", "alice");
  assert.equal(r.rc, 0, r.all);
  has(r.out, "To ask again: run this ship again with the same --reviewer\n");
  lacks(r.out, "request-review");
});

test("on the direct flow a refused request leaves the merge as it was", async (t) => {
  const run = shipRun(t, await direct(t));
  run.stub.existing = OPEN;
  run.stub.editRc = 1;
  const r = await run.ship("--reviewer", "alice");
  assert.equal(r.rc, 0, r.all);
  has(r.out, "no review requested from alice: the forge refused: ");
  lacks(r.out, "not landed");
  assert.notEqual(run.stub.mergeArgv, undefined);
});
