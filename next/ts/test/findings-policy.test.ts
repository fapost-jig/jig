// The findings policy of the port (adr-20261207-review-findings-are-decided-in-the-task): no open P2 or P3 ships and
// none is handed to a task of its own, a P2 or P3 the author fixed is closed on the evidence of the task's checks, a resolved P2 or P3 is never reopened, a resolved P0 or P1 only with a reason,
// and a P2 or P3 dismissed while the review receipt is current leaves it current. An intended difference from 0.51.2.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { minorSeverity, reopenRefusal } from "../src/core/task/ledger.ts";
import { fixesRefusal, p3FixesRefusal } from "../src/core/task/receipt.ts";
import { openFindingsRefusal, openMinorLines } from "../src/core/task/shipsteps.ts";
import { leanNote } from "../src/core/task/route.ts";
import type { JigCtx } from "../src/core/context.ts";
import { cleanEnv, ctxFor, makeProject, proc, repoRoot, tmpDir } from "./helpers.ts";

const launcher = path.join(repoRoot, "scripts", "jig-next-ts");

function port(dir: string, args: readonly string[]): { code: number; out: string } {
  const r = proc(process.execPath, [launcher, ...args], { cwd: dir, env: cleanEnv({ HOME: dir }) });
  return { code: r.code, out: r.stdout + r.stderr };
}

function ok(dir: string, args: readonly string[]): string {
  const r = port(dir, args);
  assert.equal(r.code, 0, `${args.join(" ")}: ${r.out}`);
  return r.out;
}

/** A project whose config and ignore rules are committed, so a task's own change is all its branch differs by. */
function cleanProject(dir: string): string {
  makeProject(dir);
  fs.writeFileSync(path.join(dir, ".gitignore"), ".ai/workspace/\n.ai/runtime/\n");
  const env = cleanEnv({ HOME: dir });
  proc("git", ["add", "-A"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "config"], { cwd: dir, env });
  return dir;
}

const ledger = (dir: string): string => fs.readFileSync(path.join(dir, ".ai", "workspace", "tasks", "T-1", "findings"), "utf8");

test("openMinorLines takes the P2 and P3 lines still open, not fixed, closed or dismissed ones, nor P0/P1", () => {
  const text = [
    "F1\tP2\topen\t-\ta\t2026-12-07\t",
    "F2\tP3\tfixed\t-\tb\t2026-12-07\t",
    "F3\tP3\tdismissed\t-\tc\t2026-12-07\tfuture: x",
    "F4\tP1\topen\t-\td\t2026-12-07\t",
    "F5\tP3\topen\t-\te\t2026-12-07\t",
    "",
  ].join("\n");
  assert.deepEqual(
    openMinorLines(text).map((l) => l.split("\t")[0]),
    ["F1", "F5"],
  );
  assert.deepEqual(openMinorLines(undefined), []);
});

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

test("a ship is refused while a P2 or P3 is open, never for a draft, and names the findings", (t) => {
  const dir = makeProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1"]);
  const ctx: JigCtx = { ...ctxFor(dir), keys: { local: new Set(), localOnly: new Set() }, lib: undefined };
  assert.equal(openFindingsRefusal(ctx, "T-1", false), "");
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "serious"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "nit"]);
  const refusal = openFindingsRefusal(ctx, "T-1", false);
  assert.match(refusal, /^task ship: 2 open P2\/P3 finding\(s\) in the ledger: F1 F3; /);
  assert.match(refusal, /dismissed --reason/);
  assert.equal(openFindingsRefusal(ctx, "T-1", true), "");
  ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  ok(dir, ["task", "finding", "set", "T-1", "F3", "dismissed", "--reason", "out of scope: the parser is another task's"]);
  assert.equal(openFindingsRefusal(ctx, "T-1", false), "");
});

test("finding set keeps a resolved P2/P3 resolved and reopens a resolved P1 only with its reason", (t) => {
  const dir = makeProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "serious"]);
  ok(dir, ["task", "finding", "set", "T-1", "F1", "closed"]);
  ok(dir, ["task", "finding", "set", "T-1", "F2", "closed"]);

  let r = port(dir, ["task", "finding", "set", "T-1", "F1", "open"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /F1 is a closed P2; a resolved P2 or P3 is not reopened/);
  r = port(dir, ["task", "finding", "set", "T-1", "F2", "open"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /requires --reason/);
  assert.match(ledger(dir), /^F2\tP1\tclosed\t/m);

  ok(dir, ["task", "finding", "set", "T-1", "F2", "open", "--reason", "the fix regressed: x fails again"]);
  assert.match(ledger(dir), /^F2\tP1\topen\t-\tserious\t[0-9-]+\tthe fix regressed: x fails again$/m);
  // A reason on a finding that was not resolved is still refused.
  r = port(dir, ["task", "finding", "set", "T-1", "F2", "open", "--reason", "again"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--reason is only valid with dismissed$/m);
});

test("a P2 or P3 dismissed while the receipt is current leaves it current; a P1 dismissal or a stale receipt does not", (t) => {
  const dir = cleanProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  ok(dir, ["task", "start", "T-1"]);
  fs.writeFileSync(path.join(dir, "work.txt"), "one\n");
  const env = cleanEnv({ HOME: dir });
  proc("git", ["add", "work.txt"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "work"], { cwd: dir, env });
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P3", "--where", "-", "--summary", "nit"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "serious"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "later"]);
  ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);

  ok(dir, ["task", "finding", "set", "T-1", "F1", "dismissed", "--reason", "repair limit: left as it is"]);
  ok(dir, ["task", "finding", "set", "T-1", "F2", "dismissed", "--reason", "out of scope: the parser is another task's"]);
  assert.match(ok(dir, ["task", "receipt", "T-1", "--check"]), /receipt: current/);

  // A P1 is the person's to dismiss: the receipt is not re-pinned, and the next review signs again.
  ok(dir, ["task", "finding", "set", "T-1", "F3", "dismissed", "--reason", "the person said so"]);
  let r = port(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /receipt: stale \(findings/);

  // A receipt already stale is never made current by a dismissal.
  ok(dir, ["task", "finding", "set", "T-1", "F4", "dismissed", "--reason", "future: the hosted service"]);
  r = port(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /receipt: stale \(findings/);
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

test("receipt --fixes closes the fixed P2/P3 on its evidence and signs the receipt again over the fix", (t) => {
  const dir = cleanProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  ok(dir, ["task", "start", "T-1"]);
  const env = cleanEnv({ HOME: dir });
  fs.writeFileSync(path.join(dir, "work.txt"), "one\n");
  proc("git", ["add", "work.txt"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "work"], { cwd: dir, env });
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P3", "--where", "work.txt:1", "--summary", "nit"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "work.txt:1", "--summary", "minor"]);
  ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);

  // The fix moves the change: the receipt is stale until the author signs it again.
  fs.writeFileSync(path.join(dir, "work.txt"), "one, fixed\n");
  ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  let r = port(dir, ["task", "receipt", "T-1", "--fixes", "F1,F2", "--evidence", "green"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /F2 is open, not fixed/);
  ok(dir, ["task", "finding", "set", "T-1", "F2", "fixed"]);
  const out = ok(dir, ["task", "receipt", "T-1", "--fixes", "F1,F2", "--evidence", "tests/run.sh work:: green"]);
  assert.match(out, /^stage: review$/m);
  assert.match(out, /^fixes: F1,F2$/m);
  assert.match(out, /^evidence: tests\/run.sh work:: green$/m);
  assert.match(ledger(dir), /^F1\tP3\tclosed\twork.txt:1\tnit\t[0-9-]+\tevidence: tests\/run.sh work:: green$/m);
  assert.match(ledger(dir), /^F2\tP2\tclosed\t/m);
  assert.match(ok(dir, ["task", "receipt", "T-1", "--check"]), /receipt: current/);

  // A P1 is a reviewer's to close.
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P1", "--where", "-", "--summary", "serious"]);
  ok(dir, ["task", "finding", "set", "T-1", "F3", "fixed"]);
  r = port(dir, ["task", "receipt", "T-1", "--fixes", "F3", "--evidence", "green"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /while a P0 or P1 is unresolved \(F3\)/);
  r = port(dir, ["task", "receipt", "T-1", "--fixes", "F3"]);
  assert.match(r.out, /--fixes requires --evidence/);
});

test("receipt --fixes refuses a task with no receipt", (t) => {
  const dir = makeProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1"]);
  ok(dir, ["task", "finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "minor"]);
  ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  const r = port(dir, ["task", "receipt", "T-1", "--fixes", "F1", "--evidence", "green"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /has no receipt; --fixes signs again a review that happened/);
});

test("receipt --evidence alone refuses a task with no receipt", (t) => {
  const dir = makeProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1"]);
  const r = port(dir, ["task", "receipt", "T-1", "--evidence", "green"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /has no receipt; --evidence signs again a review that happened/);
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

test("receipt --evidence alone signs again over the P3s the review named and changes no ledger line", (t) => {
  const dir = cleanProject(tmpDir(t));
  ok(dir, ["task", "new", "T-1", "--class", "T2"]);
  ok(dir, ["task", "start", "T-1"]);
  const env = cleanEnv({ HOME: dir });
  fs.writeFileSync(path.join(dir, "work.txt"), "one\n");
  proc("git", ["add", "work.txt"], { cwd: dir, env });
  proc("git", ["commit", "-q", "-m", "work"], { cwd: dir, env });
  ok(dir, ["task", "receipt", "T-1", "--stage", "review"]);
  const ledgerFile = path.join(dir, ".ai", "workspace", "tasks", "T-1", "findings");
  const before = fs.existsSync(ledgerFile);

  fs.writeFileSync(path.join(dir, "work.txt"), "one, nit fixed\n");
  let r = port(dir, ["task", "receipt", "T-1", "--check"]);
  assert.equal(r.code, 1, r.out);
  const out = ok(dir, ["task", "receipt", "T-1", "--evidence", "tests green"]);
  assert.match(out, /^stage: review$/m);
  assert.match(out, /^fixes: P3 named in the review$/m);
  assert.match(out, /^evidence: tests green$/m);
  assert.match(ok(dir, ["task", "receipt", "T-1", "--check"]), /receipt: current/);
  assert.equal(fs.existsSync(ledgerFile), before);

  r = port(dir, ["task", "receipt", "T-1", "--evidence", "tests green", "--stage", "review"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--fixes and --evidence take no --stage/);
  r = port(dir, ["task", "receipt", "T-1", "--evidence", "a\nb"]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--evidence must be a single non-empty line/);
});

test("the lean route says what a review round decides now: P0-P2 fixed in the task, a P3 named and fixed, only a fixed P0/P1 re-reviewed", () => {
  for (const cls of ["T2", "T3", "T4"]) {
    const note = leanNote(cls);
    assert.match(note, /one review round: P0-P2 are fixed in the task and a P3 is named and fixed in the same pass, and only a fixed P0\/P1 is re-reviewed$/, cls);
    assert.doesNotMatch(note, /stay open|go to the pull request/, cls);
  }
});
