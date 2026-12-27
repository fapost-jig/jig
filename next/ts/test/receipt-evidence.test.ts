// `jig task receipt --evidence <text>` alone, through the core (convention-test-layers, layer 2): the author signs again over the
// fix of the P3s the review named in its report, which are in no ledger (adr-20261207-review-findings-are-decided-in-the-task). Each
// refusal on data is findings-policy.test.ts; `--fixes` is receipt-fixes.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { LEDGER, RECEIPT, check, receipt, receiptRepo } from "./receipt-kit.ts";

const repo = receiptRepo({ reviewed: true });
const evidence = (dir: string, text: string, ...more: string[]): ReturnType<typeof receipt> => receipt(dir, ["T-1", "--evidence", text, ...more]);

test("--evidence alone signs again over the P3s the review named, and makes no ledger", async (t) => {
  const dir = await repo(t);
  writeFile(dir, "work.txt", "one, nit fixed\n");
  assert.equal((await check(dir)).code, 1);
  const r = await evidence(dir, "tests green");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^stage: review$/m);
  assert.match(r.out, /^fixes: P3 named in the review\nevidence: tests green$/m);
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
  assert.equal(fs.existsSync(path.join(dir, LEDGER)), false);
});

test("--evidence takes no --stage beside it, is one line, and refuses a task that was never reviewed", async (t) => {
  const dir = await repo(t);
  assert.match((await evidence(dir, "tests green", "--stage", "review")).refused ?? "", /--fixes and --evidence take no --stage/);
  assert.match((await evidence(dir, "a\nb")).refused ?? "", /--evidence must be a single non-empty line/);
  fs.rmSync(path.join(dir, RECEIPT));
  assert.match((await evidence(dir, "green")).refused ?? "", /has no receipt; --evidence signs again a review that happened/);
});
