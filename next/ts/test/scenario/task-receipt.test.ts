// `jig task receipt` through the whole CLI (convention-test-layers, layer 3): that the command line reaches the core's answer —
// the exit codes and the words printed — and what the dispatcher itself says (the usage). What the receipt pins and compares is
// test/receipt-*.test.ts. Moved from task-receipt.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { git, writeFile } from "../kit.ts";
import { receiptRepo } from "../receipt-kit.ts";
import { jig } from "../task-helpers.ts";

test("jig task receipt writes the receipt, --check says it is stale after an edit, and a call with no task prints the usage", async (t) => {
  const dir = await receiptRepo()(t);
  const w = await jig(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  assert.equal(w.code, 0, w.err);
  assert.match(w.out, /^stage: review$/m);

  const cur = await jig(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(cur.code, 0, cur.err);
  assert.match(cur.out, /^receipt: current$/m);

  writeFile(dir, "work.txt", "edited after the review\n");
  git(dir, "add", "work.txt");
  const stale = await jig(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(stale.code, 1);
  assert.match(stale.out, /^receipt: stale \(diff/);

  const usage = await jig(dir, ["task", "receipt"]);
  assert.equal(usage.code, 1);
  assert.match(usage.err, /usage: jig task receipt/);
});
