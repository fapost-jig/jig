// What the merge phase of `jig task ship` tells the metrics record on the direct flow (convention-test-layers, layer 2): merged, or
// not merged with the code `shipMerge` answers. The merge phase starts from hand-made facts, with nothing sent before it. The
// staging flow's landing is ship-metrics-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShipFacts, ShipSent } from "../src/core/task/ship.ts";
import { PR, landBase } from "./land-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");
const facts: ShipFacts = { id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "", land: "" };
const sent: ShipSent = { url: PR, prBase: "main", raise: undefined, hold: "" };

test("a merge is not-merged with the forge's code until the checks and the forge let it through, and then merged", async (t) => {
  const dir = await direct(t);
  const merge = async (checks: string, mergeRc: number) => {
    const run = shipRun(t, dir);
    run.stub.head = headOf(dir);
    run.stub.checks = checks;
    run.stub.mergeRc = mergeRc;
    run.forge.shipSends = "1 commit(s) on task/T-1";
    const s = run.shipment();
    await s.merge(facts, sent);
    return { outcome: s.trail.outcome, code: s.trail.code };
  };
  assert.deepEqual(await merge("fail", 0), { outcome: "not-merged", code: "ci-red" });
  assert.deepEqual(await merge("pass", 1), { outcome: "not-merged", code: "forge-refused" });
  assert.deepEqual(await merge("pass", 0), { outcome: "merged", code: "" });
});
