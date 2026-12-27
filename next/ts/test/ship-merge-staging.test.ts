// What `jig task ship` does while it waits to land (convention-test-layers, layer 2): on the staging flow a ship at merge lands the pull
// request it opened as `jig task land` does, and keeps its shipping record while the landing waits. Moved from task-ship-git.test.ts.
// The behaviour rests on adr-20260922-unattended-runs-ask-nothing-and-merge-on-green-ci.

import assert from "node:assert/strict";
import { test } from "node:test";
import { PR, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { assertShippingRecord, shipRun, watchRecord, watchSteps } from "./ship-kit.ts";

const staging = landBase("unshipped");

test("on the staging flow a ship at merge lands the pull request it opened, keeping the shipping record while the landing waits", async (t) => {
  const dir = await staging(t);
  const steps = watchSteps(dir);
  const run = shipRun(t, dir, { wrapExec: steps.wrapExec });
  run.stub.review = "APPROVED|APPROVED";
  const seen = watchRecord(dir, run);
  const r = await run.ship();
  assert.equal(r.rc, 0, r.all);
  has(r.out, `landed ${PR} on staging`);
  assertShippingRecord(dir, seen);
  assert.deepEqual(steps.at.slice(-4), ["opens the pull request", "merges", "waits for CI", "merges"].map((s) => `T-1: ${s}`));
});
