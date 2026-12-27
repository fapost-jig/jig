// The two lines a review receipt carries of who signed it, `review_session` and `signed_at`, through the core (convention-test-layers,
// layer 2): written by a review, carried by the author's re-sign over a fix, and never what makes a receipt stale. What the answer
// read from them decides is receipt-author.test.ts, what the gates do with it receipt-author-gates.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION, SIGNED } from "./author-kit.ts";
import { T0, iso } from "./metrics-helpers.ts";
import { writeFile } from "./kit.ts";
import { LEDGER, RECEIPT, finding, receipt, receiptKey, receiptRepo, receiptText, sign } from "./receipt-kit.ts";

const repo = receiptRepo({ reviewed: true });
const signer = { env: { CLAUDE_CODE_SESSION_ID: SESSION } };

test("a review records its session and its moment, a later review its own, and neither line makes the receipt stale", async (t) => {
  const dir = await repo(t);
  const r = await sign(dir, "review", signer);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, receiptText(dir));
  assert.equal(receiptKey(dir, "review_session"), `claude-code ${SESSION}`);
  assert.equal(receiptKey(dir, "signed_at"), iso(SIGNED));

  // Signed again later, outside Claude Code: the receipt is that review's.
  assert.equal((await sign(dir, "review", { now: T0 + 900 })).code, 0);
  assert.equal(receiptKey(dir, "review_session"), "-");
  assert.equal(receiptKey(dir, "signed_at"), iso(900));

  // Both lines edited by hand: the receipt still matches what it pinned.
  writeFile(dir, RECEIPT, receiptText(dir).replace(/^review_session:.*$/m, "review_session: claude-code other").replace(/^signed_at:.*$/m, "signed_at: 2020-01-01T00:00:00Z"));
  const c = await receipt(dir, ["T-1", "--check"]);
  assert.match(c.out, /^receipt: current$/m);
  assert.equal(c.code, 0);
});

test("the author's re-sign over a fix, with --fixes or --evidence alone, carries the session and the moment of the review", async (t) => {
  const dir = await repo(t);
  assert.equal((await sign(dir, "review", signer)).code, 0);
  // Another session, at another moment.
  const later = { env: { CLAUDE_CODE_SESSION_ID: "sess-9" }, now: T0 + 900 };
  const carried = (): void => {
    assert.equal(receiptKey(dir, "review_session"), `claude-code ${SESSION}`);
    assert.equal(receiptKey(dir, "signed_at"), iso(SIGNED));
  };
  writeFile(dir, "work.txt", "one, fixed\n");
  writeFile(dir, LEDGER, finding("F1", "P2", "fixed", "work.txt:1", "minor"));
  const fixes = await receipt(dir, ["T-1", "--fixes", "F1", "--evidence", "green"], later);
  assert.equal(fixes.code, 0, fixes.err);
  assert.equal(receiptKey(dir, "fixes"), "F1");
  carried();

  writeFile(dir, "work.txt", "one, fixed again\n");
  const evidence = await receipt(dir, ["T-1", "--evidence", "green again"], later);
  assert.equal(evidence.code, 0, evidence.err);
  assert.equal(receiptKey(dir, "fixes"), "P3 named in the review");
  carried();
});
