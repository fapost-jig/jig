// What the send phase of `jig task ship` tells the metrics record (convention-test-layers, layer 2): the outcome at each stop —
// committed, pushed, opened — and the url of the pull request. One commit is made and every stop is asked of it, each by a
// shipment of its own.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShipFacts } from "../src/core/task/ship.ts";
import { PR, landBase } from "./land-kit.ts";
import { prepared, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("each stop of the send names its outcome: the commit level, a draft kept under external, the push, external, and a pull request with or without a url", async (t) => {
  const dir = await direct(t);
  const first = shipRun(t, dir);
  const { sh, f, m } = await prepared(first);
  await sh.commit(f, m);

  /** A shipment of its own over the commit, with `over` changed in the facts; `shipRequireCommits` has said what it sends. */
  const send = async (over: Partial<ShipFacts>, extra: string[] = [], setup?: (run: ReturnType<typeof shipRun>) => void) => {
    const run = shipRun(t, dir);
    run.forge.shipSends = "1 commit(s) on task/T-1";
    setup?.(run);
    const s = run.shipment(...extra);
    await s.send({ ...f, ...over }, m);
    return { outcome: s.trail.outcome, url: s.trail.url, code: s.trail.code };
  };

  assert.deepEqual(await send({ level: "commit" }), { outcome: "committed", url: "", code: "" });
  assert.deepEqual(await send({ level: "merge", staging: "staging", land: "external" }, ["--draft"]), { outcome: "committed", url: "", code: "" });
  assert.deepEqual(await send({ level: "push" }), { outcome: "pushed", url: "", code: "" });
  assert.deepEqual(await send({ level: "merge", staging: "staging", land: "external" }), { outcome: "pushed", url: "", code: "" });
  // A forge that answers a create with no url: nothing was opened that could be named.
  assert.deepEqual(
    await send({ level: "pr" }, [], (run) => void run.ctx.forge.rules.unshift({ cmd: "gh", match: /^pr create/, answer: { stdout: "" } })),
    { outcome: "pushed", url: "", code: "" },
  );
  assert.deepEqual(await send({ level: "pr" }), { outcome: "opened", url: PR, code: "" });
});
