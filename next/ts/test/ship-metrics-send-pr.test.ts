// What the send phase of `jig task ship` tells the metrics record at the pull request (convention-test-layers, layer 2): opened with
// its url, or pushed when the forge names none. The stops before a pull request are ship-metrics-send.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShipFacts, ShipMessage } from "../src/core/task/ship.ts";
import { PR, landBase } from "./land-kit.ts";
import { shipRun } from "./ship-kit.ts";

const direct = landBase("direct");
const facts: ShipFacts = { id: "T-1", level: "merge", key: "agent.git", branch: "task/T-1", base: "main", staging: "", land: "" };
const message: ShipMessage = { messageFile: "msg.txt", bodyFile: "", title: "", through: "" };

test("a pull request with a url is opened and recorded; a forge that answers a create with none leaves the ship pushed", async (t) => {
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

  // A forge that answers a create with no url: nothing was opened that could be named.
  assert.deepEqual(
    await send({ level: "pr" }, [], (run) => void run.ctx.forge.rules.unshift({ cmd: "gh", match: /^pr create/, answer: { stdout: "" } })),
    { outcome: "pushed", url: "", code: "" },
  );
  assert.deepEqual(await send({ level: "pr" }), { outcome: "opened", url: PR, code: "" });
});
