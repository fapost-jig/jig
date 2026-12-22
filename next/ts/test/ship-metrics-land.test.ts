// What the merge phase of `jig task ship` tells the metrics record on the staging flow (convention-test-layers, layer 2): the
// landing of the pull request ends landed, or not landed with a code — `review` for a person's decision (exit 3), else the
// landing's own. A conflict (exit 5) is ship-metrics-conflict.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShipFacts, ShipSent } from "../src/core/task/ship.ts";
import { writeFile } from "./kit.ts";
import { PR, landBase } from "./land-kit.ts";
import { shipRun } from "./ship-kit.ts";

const shipped = landBase("shipped");
const facts: ShipFacts = { id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "staging", land: "pr" };
const sent: ShipSent = { url: PR, prBase: "staging", raise: undefined, hold: "" };

test("a landing is not-landed for a person's review or with the forge's code, and then landed", async (t) => {
  const dir = await shipped(t);
  // The ship command names a message file; the merge phase reads none.
  writeFile(dir, "msg.txt", "Ship T-1\n");
  const land = async (review: string, checks: string) => {
    const run = shipRun(t, dir);
    run.stub.review = review;
    run.stub.checks = checks;
    const s = run.shipment();
    const rc = await s.merge(facts, sent);
    return { rc, outcome: s.trail.outcome, code: s.trail.code };
  };
  assert.deepEqual(await land("|", "pass"), { rc: 3, outcome: "not-landed", code: "review" });
  assert.deepEqual(await land("APPROVED|APPROVED", "fail"), { rc: 0, outcome: "not-landed", code: "ci-red" });
  assert.deepEqual(await land("APPROVED|APPROVED", "pass"), { rc: 0, outcome: "landed", code: "" });
});
