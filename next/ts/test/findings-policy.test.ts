// The findings policy (adr-20261217-only-p0-and-p1-block-a-ship, after adr-20261207-review-findings-are-decided-in-the-task), on data
// (convention-test-layers, layer 1): a P2 or P3 the author fixed is closed on the evidence of the task's checks, a resolved P2 or P3
// is never reopened, a resolved P0 or P1 only with a reason. The ledger's commands are findings-deferred.test.ts and
// task-findings-ledger.test.ts, the re-sign of the receipt receipt-fixes.test.ts and receipt-evidence.test.ts, what a ship does to an
// open P2 or P3 ship-deferral.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { minorSeverity, reopenRefusal } from "../src/core/task/ledger.ts";
import { fixesRefusal, p3FixesRefusal } from "../src/core/task/receipt.ts";
import { leanNote } from "../src/core/task/route.ts";

test("reopenRefusal refuses a resolved P2 or P3, and a resolved P0 or P1 without a reason", () => {
  assert.equal(minorSeverity("P2"), true);
  assert.equal(minorSeverity("P1"), false);
  assert.match(reopenRefusal("F1", "P2", "closed", ""), /F1 is a closed P2; a resolved P2 or P3 is not reopened/);
  assert.match(reopenRefusal("F1", "P3", "dismissed", "why"), /is not reopened/);
  assert.match(reopenRefusal("F2", "P1", "closed", ""), /reopening the closed P1 F2 requires --reason/);
  assert.equal(reopenRefusal("F2", "P0", "dismissed", "regressed"), "");
  // Not resolved: a fix sent back is not a reopening.
  assert.equal(reopenRefusal("F3", "P2", "fixed", ""), "");
  assert.equal(reopenRefusal("F3", "P2", "open", ""), "");
});

test("fixesRefusal lets the author close only fixed P2/P3, with nothing blocking and only the change and ledger moved", () => {
  const ledger = ["F1\tP2\tfixed\t-\ta\t2026-12-07\t", "F2\tP3\topen\t-\tb\t2026-12-07\t", "F3\tP1\tclosed\t-\tc\t2026-12-07\t", ""].join("\n");
  assert.equal(fixesRefusal(["diff", "findings"], ledger, ["F1"], "tests/run.sh x:: green"), "");
  assert.equal(fixesRefusal([], ledger, ["F1"], "green"), "");
  assert.match(fixesRefusal(["diff", "context"], ledger, ["F1"], "green"), /stale in context; that needs a re-review/);
  assert.match(fixesRefusal(["design"], ledger, ["F1"], "green"), /stale in design/);
  assert.match(fixesRefusal([], ledger, ["F2"], "green"), /F2 is open, not fixed/);
  assert.match(fixesRefusal([], ledger, ["F3"], "green"), /F3 is a P1; only a P2 or P3/);
  assert.match(fixesRefusal([], ledger, ["F9"], "green"), /unknown finding: F9/);
  assert.match(fixesRefusal([], ledger, [""], "green"), /names no finding/);
  assert.match(fixesRefusal([], ledger, ["F1"], ""), /--evidence must be a single non-empty line/);
  const blocked = `${ledger}F4\tP1\tfixed\t-\td\t2026-12-07\t\n`;
  assert.match(fixesRefusal([], blocked, ["F1"], "green"), /while a P0 or P1 is unresolved \(F4\)/);
});

test("p3FixesRefusal signs again over the P3s a review named, with nothing per id", () => {
  const ledger = ["F1\tP2\tclosed\t-\ta\t2026-12-07\tevidence: x", ""].join("\n");
  assert.equal(p3FixesRefusal(["diff", "findings"], ledger, "tests green"), "");
  const waiting = `${ledger}F2\tP2\tfixed\t-\tb\t2026-12-07\t\nF3\tP3\tfixed\t-\tc\t2026-12-07\t\n`;
  assert.match(p3FixesRefusal(["diff"], waiting, "green"), /F2,F3 fixed and not closed; close them with --fixes F2,F3/);
  const one = `${ledger}F2\tP2\tfixed\t-\tb\t2026-12-07\t\n`;
  assert.match(p3FixesRefusal([], one, "green"), /F2 fixed and not closed; close it with --fixes F2 /);
  assert.equal(p3FixesRefusal([], "", "green"), "");
  assert.match(p3FixesRefusal(["diff", "context"], ledger, "green"), /--evidence cannot sign a receipt stale in context; that needs a re-review/);
  assert.match(p3FixesRefusal(["design"], ledger, "green"), /stale in design/);
  assert.match(p3FixesRefusal([], ledger, ""), /--evidence must be a single non-empty line/);
  assert.match(p3FixesRefusal([], ledger, "a\nb"), /--evidence must be a single non-empty line/);
  assert.match(p3FixesRefusal([], ledger, "a\tb"), /--evidence must be a single non-empty line/);
  const open = `${ledger}F4\tP1\topen\t-\td\t2026-12-07\t\n`;
  assert.match(p3FixesRefusal([], open, "green"), /while a P0 or P1 is unresolved \(F4\)/);
  const fixed = `${ledger}F5\tP0\tfixed\t-\te\t2026-12-07\t\n`;
  assert.match(p3FixesRefusal([], fixed, "green"), /while a P0 or P1 is unresolved \(F5\)/);
});

test("the lean route says what a review round decides now: a P0/P1 fixed and re-reviewed, a P2 fixed only when cheap, a P3 always deferred", () => {
  for (const cls of ["T2", "T3", "T4"]) {
    const note = leanNote(cls);
    assert.match(note, /one review round: a P0\/P1 is fixed and re-reviewed; a P2 is fixed in the same pass only when cheap, else deferred; a P3 is always deferred$/, cls);
    assert.doesNotMatch(note, /P2\/P3/, cls);
    assert.doesNotMatch(note, /stay open|go to the pull request|P0-P2/, cls);
  }
});
