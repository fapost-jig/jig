// What the send phase of `jig task ship` tells the metrics record (convention-test-layers, layer 2): the outcome at each stop —
// committed, pushed. With a pull request: ship-metrics-send-pr.test.ts. Each stop is asked by a shipment of its own, from hand-made facts;
// nothing is committed first (a push of the task's branch as it stands is a push).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShipFacts, ShipMessage } from "../src/core/task/ship.ts";
import { landBase } from "./land-kit.ts";
import { shipRun } from "./ship-kit.ts";

const direct = landBase("direct");
const facts: ShipFacts = { id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "", land: "" };
const message: ShipMessage = { messageFile: "msg.txt", bodyFile: "", title: "", through: "" };

test("each stop of the send names its outcome: the commit level, a draft kept under external, the push and external", async (t) => {
  const dir = await direct(t);

  /** A shipment of its own with `over` changed in the facts; the ship has said what it sends, as after a commit. */
  const send = async (over: Partial<ShipFacts>, extra: string[] = [], setup?: (run: ReturnType<typeof shipRun>) => void) => {
    const run = shipRun(t, dir);
    run.forge.shipSends = "1 commit(s) on task/T-1";
    setup?.(run);
    const s = run.shipment(...extra);
    await s.send({ ...facts, ...over }, message);
    return { outcome: s.trail.outcome, url: s.trail.url, code: s.trail.code };
  };

  assert.deepEqual(await send({ level: "commit" }), { outcome: "committed", url: "", code: "" });
  assert.deepEqual(await send({ level: "merge", staging: "staging", land: "external" }, ["--draft"]), { outcome: "committed", url: "", code: "" });
  assert.deepEqual(await send({ level: "push" }), { outcome: "pushed", url: "", code: "" });
  assert.deepEqual(await send({ level: "merge", staging: "staging", land: "external" }), { outcome: "pushed", url: "", code: "" });
});
