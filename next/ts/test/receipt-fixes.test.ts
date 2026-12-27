// `jig task receipt --fixes <F-id>,... --evidence <text>` through the core (convention-test-layers, layer 2): the author closes the
// fixed P2 and P3 on the evidence of the task's checks and signs the receipt again; a P1 is a reviewer's to close
// (adr-20261207-review-findings-are-decided-in-the-task). Each refusal on data is findings-policy.test.ts; `--evidence` alone is
// receipt-evidence.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readFile, writeFile } from "./kit.ts";
import { DAY, LEDGER, RECEIPT, check, finding, receipt, receiptRepo } from "./receipt-kit.ts";

const repo = receiptRepo({ reviewed: true });
const fixes = (dir: string, ids: string, ...evidence: string[]): ReturnType<typeof receipt> => receipt(dir, ["T-1", "--fixes", ids, ...evidence]);
const green = ["--evidence", "tests/run.sh work:: green"];

test("--fixes closes the fixed P2 and P3 on its evidence and signs the receipt again over the fix; one still open refuses it whole", async (t) => {
  const dir = await repo(t);
  const nit = finding("F1", "P3", "fixed", "work.txt:1", "nit");
  const other = finding("F3", "P2", "open", "-", "not named");
  writeFile(dir, "work.txt", "one, fixed\n");
  writeFile(dir, LEDGER, nit + finding("F2", "P2", "open", "work.txt:1", "minor") + other);
  const before = [readFile(dir, LEDGER), readFile(dir, RECEIPT)];
  assert.match((await fixes(dir, "F1,F2", ...green)).refused ?? "", /F2 is open, not fixed/);
  assert.deepEqual([readFile(dir, LEDGER), readFile(dir, RECEIPT)], before, "a refusal writes nothing");

  writeFile(dir, LEDGER, nit + finding("F2", "P2", "fixed", "work.txt:1", "minor") + other);
  const r = await fixes(dir, "F1,F2", ...green);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^stage: review$/m);
  assert.match(r.out, /^fixes: F1,F2\nevidence: tests\/run\.sh work:: green$/m);
  const closed = (line: string): string => line.replace("\tfixed\t", "\tclosed\t").replace(`${DAY}\t`, `${DAY}\tevidence: tests/run.sh work:: green`);
  assert.equal(readFile(dir, LEDGER), closed(nit) + closed(finding("F2", "P2", "fixed", "work.txt:1", "minor")) + other);
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
});

test("--fixes refuses a P1, a run without evidence and a task that was never reviewed", async (t) => {
  const dir = await repo(t);
  writeFile(dir, LEDGER, finding("F1", "P1", "fixed", "-", "serious") + finding("F2", "P2", "fixed", "-", "minor"));
  assert.match((await fixes(dir, "F1", ...green)).refused ?? "", /while a P0 or P1 is unresolved \(F1\)/);
  assert.match((await fixes(dir, "F1")).refused ?? "", /--fixes requires --evidence/);
  fs.rmSync(path.join(dir, RECEIPT));
  assert.match((await fixes(dir, "F2", ...green)).refused ?? "", /has no receipt; --fixes signs again a review that happened/);
});
