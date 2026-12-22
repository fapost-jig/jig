// A landing the forge did not allow, as `jig task ship` records it (convention-test-layers, layer 2): not-landed with the landing's
// own code. The other ends of a landing are ship-metrics-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { PR, landBase } from "./land-kit.ts";
import { shipRun } from "./ship-kit.ts";

const shipped = landBase("shipped");

test("a landing whose CI is red is not-landed with the landing's code", async (t) => {
  const dir = await shipped(t);
  writeFile(dir, "msg.txt", "Ship T-1\n");
  const run = shipRun(t, dir);
  run.stub.review = "APPROVED|APPROVED";
  run.stub.checks = "fail";
  const s = run.shipment();
  const rc = await s.merge({ id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "staging", land: "pr" }, { url: PR, prBase: "staging", raise: undefined, hold: "" });
  assert.deepEqual({ rc, outcome: s.trail.outcome, code: s.trail.code }, { rc: 0, outcome: "not-landed", code: "ci-red" });
});
