// The author's re-signs of a receipt read nothing new and say nothing about unread rules, and a list that cannot be made never
// stops a receipt (task receipt-needs-review-guard; convention-test-layers, layer 2). The rest is review-rules-receipt.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFile } from "./kit.ts";
import { finding, LEDGER, receipt, receiptRepo, receiptText, sign } from "./receipt-kit.ts";

const WORK = ".ai/knowledge/rule-work.md";

const convention = receiptRepo({ convention: true });

test("neither --fixes nor --evidence warns, although the rules are still unread", async (t) => {
  const dir = await convention(t);
  writeFile(dir, "work.txt", "one\n");
  assert.match((await sign(dir)).err, /rule document/);
  writeFile(dir, LEDGER, finding("F1", "P2", "fixed", "work.txt:1", "a fix"));
  writeFile(dir, "work.txt", "two\n");
  const fixes = await receipt(dir, ["T-1", "--fixes", "F1", "--evidence", "ran"]);
  assert.equal(fixes.code, 0, fixes.err);
  assert.ok(!fixes.err.includes("rule document"), fixes.err);
  writeFile(dir, "work.txt", "three\n");
  const again = await receipt(dir, ["T-1", "--evidence", "ran"]);
  assert.equal(again.code, 0, again.err);
  assert.ok(!again.err.includes("rule document"), again.err);
});

test("knowledge that cannot be resolved does not stop the receipt: one line says the list was not made", async (t) => {
  const dir = await convention(t);
  writeFile(dir, WORK, "---\nid: rule-work\ntype: convention\nstatus: accepted\npaths:\n  - work.txt\nrequires:\n  - convention-gone\n---\n");
  writeFile(dir, "work.txt", "one\n");
  const r = await sign(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, receiptText(dir));
  assert.match(r.err, /^jig: warning: task receipt: the rule documents with no review acknowledgement could not be listed: [^\n]*convention-gone[^\n]*\n$/);
});
