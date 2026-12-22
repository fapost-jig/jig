// A landing that stops on a conflict, as `jig task ship` records it (convention-test-layers, layer 2): not-landed with `conflict`.
// The other ends of a landing are ship-metrics-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { PR, conflicting, landBase } from "./land-kit.ts";
import { shipRun } from "./ship-kit.ts";

const conflict = landBase("conflict");

test("a landing that conflicts is not-landed with conflict, and the ship exits 5", async (t) => {
  const dir = await conflict(t);
  writeFile(dir, "msg.txt", "Ship T-1\n");
  const run = shipRun(t, dir, { stub: conflicting(dir) });
  const s = run.shipment();
  const rc = await s.merge({ id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "staging", land: "pr" }, { url: PR, prBase: "staging", raise: undefined, hold: "" });
  assert.equal(rc, 5, run.out() + run.err());
  assert.deepEqual({ outcome: s.trail.outcome, code: s.trail.code }, { outcome: "not-landed", code: "conflict" });
});
