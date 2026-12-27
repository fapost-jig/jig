// What the deferral a ship makes (`deferOpenMinor`, core/task/ledger.ts) leaves of the review receipt, which pins the findings ledger
// (adr-20261217-only-p0-and-p1-block-a-ship; convention-test-layers, layer 2). When a ship defers is ship-deferral.test.ts; a
// person's own deferral is findings-deferred.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { deferOpenMinor } from "../src/core/task/ledger.ts";
import { coreCtx, readFile, writeFile } from "./kit.ts";
import { DAY, LEDGER, check, finding, receiptRepo } from "./receipt-kit.ts";

test("a ship's deferral leaves a current receipt current, and does not make a stale one current", async (t) => {
  const dir = await receiptRepo({ reviewed: true, ledger: finding("F1", "P2", "open", "-", "a") })(t);
  const defer = (): Promise<string[]> => deferOpenMinor(coreCtx(dir), "T-1", () => {});
  assert.deepEqual(await defer(), ["F1"]);
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });

  // A finding the review did not see.
  writeFile(dir, LEDGER, readFile(dir, LEDGER) + finding("F2", "P3", "open", "-", "b"));
  assert.deepEqual(await defer(), ["F2"]);
  assert.deepEqual(await check(dir), { code: 1, out: `receipt: stale (findings, reviewed ${DAY})` });
});
