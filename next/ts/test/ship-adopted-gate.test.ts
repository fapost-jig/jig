// The gates of `jig task ship` hold for a round: an open P1 refuses it (task review-round-on-open-pr; layer 2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "./kit.ts";
import { openInto, round } from "./ship-adopted-kit.ts";
import { landBase, localSet, taskFile } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { headOf, shipRun } from "./ship-kit.ts";

const direct = landBase("direct");


test("an open P1 refuses the ship of a round, and nothing is committed or sent", async (t) => {
  const dir = await direct(t);
  round(dir, "main");
  localSet(dir, "agent.git", "pr");
  writeFile(dir, taskFile(dir, "findings").slice(dir.length + 1), "F1\tP1\topen\tpr.txt:1\ta thread\t2026-12-26\t\tpull-request\t1\n");
  const before = headOf(dir);
  const run = shipRun(t, dir);
  openInto(run.stub, "main");
  const r = await run.ship();
  assert.equal(r.rc, 1, r.all);
  has(r.all, "1 blocking finding (F1 P1 open pr.txt:1)");
  assert.equal(headOf(dir), before);
  assert.equal(run.stub.createArgv, undefined);
});
