// The ends of a landing that have their own words, as `jig task ship` records them (convention-test-layers, layer 2): not-landed with
// the landing's own code, and landed for a pull request the forge already shows merged. The other ends are ship-metrics-land.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { PR, landBase } from "./land-kit.ts";
import { shipRun } from "./ship-kit.ts";

const shipped = landBase("shipped");

test("a landing whose CI is red is not-landed with the landing's code, and one already merged on the forge is landed", async (t) => {
  const dir = await shipped(t);
  writeFile(dir, "msg.txt", "Ship T-1\n");
  const land = async (state: string | undefined) => {
    const run = shipRun(t, dir);
    run.stub.review = "APPROVED|APPROVED";
    run.stub.checks = "fail";
    run.stub.state = state;
    const s = run.shipment();
    const rc = await s.merge({ id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "staging", land: "pr" }, { url: PR, prBase: "staging", raise: undefined, hold: "" });
    return { rc, outcome: s.trail.outcome, code: s.trail.code };
  };
  assert.deepEqual(await land(undefined), { rc: 0, outcome: "not-landed", code: "ci-red" });
  assert.deepEqual(await land("MERGED"), { rc: 0, outcome: "landed", code: "" });
});
