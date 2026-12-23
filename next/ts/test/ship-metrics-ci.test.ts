// A whole ship whose CI is red (convention-test-layers, layer 2): its line is not-merged with ci-red and the pull request's url. That
// the ship after it names CI as its cause is `recordShip`'s own rule (metrics-ships.test.ts), and the join that reads the line
// before is ship-metrics-whole.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readEventLines } from "../src/core/metrics/store.ts";
import { coreCtx } from "./kit.ts";
import { PR, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("a ship whose CI is red leaves a line not-merged with ci-red and the pull request's url", async (t) => {
  const dir = await direct(t);
  const red = shipRun(t, dir);
  red.stub.checks = "fail";
  const first = await red.ship();
  assert.equal(first.rc, 0, first.all);
  has(first.out, "not merged: a check failed");
  const got = readEventLines(coreCtx(dir), "ship", "T-1");
  assert.deepEqual(got.map((l) => [l["n"], l["level"], l["outcome"], l["code"], l["cause"]]), [[1, "merge", "not-merged", "ci-red", null]]);
  assert.equal(got[0]?.["pr_url"], PR);
});
