// A ship whose CI is red, and the ship after it (convention-test-layers, layer 2): the first leaves not-merged with ci-red and the
// pull request's url, the second is merged and names CI as its cause.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readEventLines } from "../src/core/metrics/store.ts";
import { coreCtx } from "./kit.ts";
import { PR, landBase } from "./land-kit.ts";
import { has } from "./promote-kit.ts";
import { shipRun } from "./ship-kit.ts";

const direct = landBase("direct");

test("a ship whose CI is red is not-merged with ci-red, and the ship after it names CI as its cause", async (t) => {
  const dir = await direct(t);
  const red = shipRun(t, dir);
  red.stub.checks = "fail";
  const first = await red.ship();
  assert.equal(first.rc, 0, first.all);
  has(first.out, "not merged: a check failed");
  const second = await shipRun(t, dir).ship();
  assert.equal(second.rc, 0, second.all);
  const got = readEventLines(coreCtx(dir), "ship", "T-1");
  assert.deepEqual(
    got.map((l) => [l["n"], l["level"], l["outcome"], l["code"], l["cause"], l["cause_code"]]),
    [
      [1, "merge", "not-merged", "ci-red", null, null],
      [2, "merge", "merged", null, "ci", "ci-red"],
    ],
  );
  assert.equal(got[0]?.["pr_url"], PR);
});
