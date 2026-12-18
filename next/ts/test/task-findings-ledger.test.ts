// `jig task finding add|set` and `jig task findings`: the review's findings ledger of a task (`task_finding_add`,
// `task_finding_set`, `task_findings` of the bash scripts/lib/task.sh). Moved from tests/task.t.sh (task
// bash-tests-to-ts-3). The behaviour rests on adr-20260921-review-findings-block-completion and, for what a resolved
// finding may become again, on adr-20261207-review-findings-are-decided-in-the-task (a resolved P2 is never reopened, a
// resolved P1 only with a reason; the policy itself is in findings-policy.test.ts). The ledger is read from the file the
// commands write, so a change of its columns shows here.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { jigTask, ok, readFile, taskDir, taskProject } from "./task-helpers.ts";

const ledgerPath = (dir: string): string => path.join(taskDir(dir, "T-1"), "findings");
const ledger = (dir: string): string => fs.readFileSync(ledgerPath(dir), "utf8");

/** A project with T-1 filed (no ledger yet). */
async function filed(t: { after(fn: () => void): void }): Promise<string> {
  const dir = taskProject(t);
  await ok(dir, ["task", "new", "T-1"]);
  return dir;
}

const add = (dir: string, severity: string, where: string, summary: string) =>
  jigTask(dir, ["finding", "add", "T-1", "--severity", severity, "--where", where, "--summary", summary]);

test("finding add numbers the findings in order, prints the id and writes one tab-separated line each", async (t) => {
  const dir = await filed(t);
  let r = await add(dir, "P1", "scripts/lib/task.sh:10", "first");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "F1\n");
  r = await add(dir, "P2", "-", "second");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "F2\n");
  const lines = ledger(dir).split("\n");
  assert.match(lines[0] as string, /^F1\tP1\topen\tscripts\/lib\/task\.sh:10\tfirst\t\d{4}-\d\d-\d\d\t\t\t$/);
  assert.match(lines[1] as string, /^F2\tP2\topen\t-\tsecond\t\d{4}-\d\d-\d\d\t\t\t$/);
});

test("finding add refuses a bad severity, an empty or multi-field text, a missing flag and an unknown task, and leaves the ledger as it was", async (t) => {
  const dir = await filed(t);
  const refuse = async (args: readonly string[], message: RegExp): Promise<void> => {
    const r = await jigTask(dir, ["finding", "add", ...args]);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, message);
  };
  await refuse(["T-1", "--severity", "P9", "--where", "-", "--summary", "x"], /invalid severity: P9/);
  await refuse(["T-1", "--severity", "P1", "--where", "-", "--summary", ""], /--summary must not be empty/);
  await refuse(["T-1", "--severity", "P1", "--where", "-", "--summary", "a\tb"], /--summary must be a single line with no tab/);
  await refuse(["T-1", "--severity", "P1", "--where", "a\tb", "--summary", "x"], /--where must be a single line with no tab/);
  await refuse(["T-1", "--where", "-", "--summary", "x"], /--severity is required/);
  await refuse(["T-1", "--severity", "P1", "--summary", "x"], /--where is required/);
  await refuse(["T-1", "--severity", "P1", "--where", "-"], /--summary is required/);
  await refuse(["NOPE", "--severity", "P1", "--where", "-", "--summary", "x"], /unknown task: NOPE/);
  // Every refusal came before the file was touched: none was created, and an existing ledger is byte-identical.
  assert.equal(fs.existsSync(ledgerPath(dir)), false);
  await add(dir, "P1", "-", "first");
  const before = ledger(dir);
  await refuse(["T-1", "--severity", "P9", "--where", "-", "--summary", "x"], /invalid severity/);
  assert.equal(ledger(dir), before);
  assert.deepEqual(fs.readdirSync(taskDir(dir, "T-1")).filter((n) => n.startsWith("findings.tmp")), []);
});

test("finding set dismissed records its reason, keeping a backslash literal, and refuses a missing or misplaced reason", async (t) => {
  const dir = await filed(t);
  await add(dir, "P2", "-", "x");
  let r = await jigTask(dir, ["finding", "set", "T-1", "F1", "dismissed"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /dismissed requires --reason/);
  assert.match(ledger(dir), /\topen\t/);
  r = await jigTask(dir, ["finding", "set", "T-1", "F1", "fixed", "--reason", "irrelevant"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /--reason is only valid with dismissed/);

  r = await jigTask(dir, ["finding", "set", "T-1", "F1", "dismissed", "--reason", "not a real bug"]);
  assert.equal(r.code, 0, r.err);
  assert.match(ledger(dir), /^F1\tP2\tdismissed\t-\tx\t[0-9-]+\tnot a real bug\t\t$/m);

  // The reason is stored as written: no escape of a backslash is read.
  const d2 = await filed(t);
  await add(d2, "P2", "-", "x");
  await ok(d2, ["task", "finding", "set", "T-1", "F1", "dismissed", "--reason", "path C:\\temp\\new is fine"]);
  const lines = ledger(d2).split("\n").filter((l) => l !== "");
  assert.equal(lines.length, 1);
  const fields = (lines[0] as string).split("\t");
  assert.equal(fields.length, 9);
  assert.equal(fields[6], "path C:\\temp\\new is fine");
});

test("finding set refuses an invalid status, an unknown finding and a task with no ledger", async (t) => {
  const dir = await filed(t);
  let r = await jigTask(dir, ["finding", "set", "T-1", "F1", "closed"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /no findings recorded for task: T-1/);
  await add(dir, "P2", "-", "x");
  r = await jigTask(dir, ["finding", "set", "T-1", "F1", "nope"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /invalid status: nope/);
  r = await jigTask(dir, ["finding", "set", "T-1", "F9", "closed"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown finding: F9/);
});

test("a closed or dismissed finding is followed only by open, which clears the old reason; a P2 is not reopened at all", async (t) => {
  const dir = await filed(t);
  await add(dir, "P1", "-", "serious");
  await ok(dir, ["task", "finding", "set", "T-1", "F1", "closed"]);
  let r = await jigTask(dir, ["finding", "set", "T-1", "F1", "fixed"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /F1 is closed; only `open` follows it/);
  r = await jigTask(dir, ["finding", "set", "T-1", "F1", "open", "--reason", "regressed"]);
  assert.equal(r.code, 0, r.err);
  assert.match(ledger(dir), /^F1\tP1\topen\t/m);

  await ok(dir, ["task", "finding", "set", "T-1", "F1", "dismissed", "--reason", "not applicable"]);
  r = await jigTask(dir, ["finding", "set", "T-1", "F1", "closed"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /F1 is dismissed; only `open` follows it/);
  r = await jigTask(dir, ["finding", "set", "T-1", "F1", "open", "--reason", "it is back"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!ledger(dir).includes("not applicable"));

  // adr-20261207-review-findings-are-decided-in-the-task: a resolved P2 stays resolved (bash let it reopen).
  await add(dir, "P2", "-", "minor");
  await ok(dir, ["task", "finding", "set", "T-1", "F2", "closed"]);
  r = await jigTask(dir, ["finding", "set", "T-1", "F2", "open"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /F2 is a closed P2; a resolved P2 or P3 is not reopened/);
});

test("findings lists the ledger, counts the blocking P0/P1 and --blocking prints only those and exits 1 while any is left", async (t) => {
  const dir = await filed(t);
  let r = await jigTask(dir, ["findings", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /no findings/);
  assert.match(r.out, /blocking: 0/);
  r = await jigTask(dir, ["findings", "NOPE"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown task: NOPE/);

  await add(dir, "P1", "a.sh:1", "blocking one");
  await add(dir, "P2", "-", "not blocking");
  r = await jigTask(dir, ["findings", "T-1"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /F1 P1 open a\.sh:1 blocking one/);
  assert.match(r.out, /F2 P2 open - not blocking/);
  assert.match(r.out, /blocking: 1/);

  r = await jigTask(dir, ["findings", "T-1", "--blocking"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /F1 P1 open/);
  assert.ok(!r.out.includes("F2"), r.out);
  assert.match(r.out, /blocking: 1/);

  const d2 = await filed(t);
  await add(d2, "P3", "-", "x");
  r = await jigTask(d2, ["findings", "T-1", "--blocking"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("P3"), r.out);
  assert.match(r.out, /blocking: 0/);
  assert.ok(readFile(d2, ".ai/workspace/tasks/T-1/findings").includes("P3"));
});
