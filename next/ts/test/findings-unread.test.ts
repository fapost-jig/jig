// A finding that could not be read is not "no finding" (convention-not-read-is-not-empty): the reads across tasks, the ledger of
// one task and the gates that ask it refuse with the reason, and `jig context` still prints what it can
// (adr-20261216-past-findings-reach-the-agent-in-context). Layer 2 (convention-test-layers).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { pastFindingLines } from "../src/core/context/findings.ts";
import { fileSweep } from "../src/core/housekeeping/sweep.ts";
import { metricsData, metricsText } from "../src/core/metrics/report.ts";
import { openDbReadOnly } from "../src/core/storage/sqlite.ts";
import { taskFindings } from "../src/core/task/findings.ts";
import { blockingFindings } from "../src/core/status/world.ts";
import { taskFinding } from "../src/core/task/ledger.ts";
import { blockingMessage } from "../src/core/task/signoff.ts";
import { tmpDir } from "./helpers.ts";
import { coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import { DAY, LEDGER, finding } from "./receipt-kit.ts";

/** A repository with the live task T-1. */
const filed = repoOnce("findings-unread", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".ai/workspace/tasks/T-1/state", `task_id: T-1\nclass: T2\nstatus: active\ncreated_at: ${DAY}\n`);
  return dir;
});

const quiet = (): void => undefined;
const run = (dir: string, ...args: string[]): { out: string; rc: number } => taskFindings(coreCtx(dir), args, quiet);
const LIVE = "F1\tP1\tdeferred\tsrc/live.ts:1\tlive one\t2026-11-20\t\treview\t\n";
const STORE = ".ai/runtime/jig.db";

const stored = (n: number): string =>
  `${JSON.stringify({ v: 1, kind: "finding", at: "2026-11-21T10:00:00Z", task: "old", finding: `F${n}`, severity: "P1", status: "deferred", where: "src/z.ts:3", summary: `marker-${n}- ${"x".repeat(300)}`, date: "2026-11-20", reason: null, finder: "review", finder_source: "flag" })}\n`;

/** A live task and a store of 400 findings of a closed one, imported. */
function withStore(t: TestContext): string {
  const dir = filed(t);
  writeFile(dir, LEDGER, LIVE);
  writeFile(dir, ".ai/runtime/extract.jsonl", Array.from({ length: 400 }, (_, i) => stored(i + 1)).join(""));
  assert.match(run(dir, "--deferred").out, /deferred: 401/);
  return dir;
}

/** The store with the head of one page in the middle of the table overwritten. */
function damaged(t: TestContext): string {
  const dir = withStore(t);
  const file = path.join(dir, STORE);
  assert.equal(fs.existsSync(`${file}-wal`) && fs.statSync(`${file}-wal`).size > 0, false);
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf("marker-200-");
  assert.ok(at > 0);
  bytes.fill(0xab, at - (at % 4096), at - (at % 4096) + 64);
  fs.writeFileSync(file, bytes);
  const db = openDbReadOnly(file, { immutable: true });
  try {
    db.prepare("SELECT 1 FROM finding LIMIT 1").get();
    assert.throws(() => db.prepare("SELECT * FROM finding ORDER BY rowid").all());
  } finally {
    db.close();
  }
  return dir;
}

const BOTH = [["--since", "2026-11-01"], ["--deferred"]];
const refused = (dir: string, why: RegExp): void => {
  for (const args of BOTH) assert.throws(() => run(dir, ...args), why, args[0] as string);
};

test("a store with one damaged page is refused, never counted as the findings that are left", (t) => {
  const dir = damaged(t);
  refused(dir, /cannot read \.ai\/runtime\/jig\.db: .+/);
});

test("jig context still names the live findings over a damaged store, and does not fail", (t) => {
  const dir = damaged(t);
  assert.match(pastFindingLines(coreCtx(dir), ["src/live.ts"], ""), /live one/);
});

test("finding set of a task that left the workspace says the store cannot be read, not that the task is unknown", async (t) => {
  const dir = damaged(t);
  await assert.rejects(taskFinding(coreCtx(dir), ["set", "old", "F1", "closed"], quiet, quiet), /cannot read \.ai\/runtime\/jig\.db/);
});

test("a stored row that cannot be parsed is refused", (t) => {
  const dir = withStore(t);
  const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(path.join(dir, STORE));
  db.exec("UPDATE finding SET extra = 'not json' WHERE finding = 'F7'");
  db.close();
  refused(dir, /cannot read \.ai\/runtime\/jig\.db: .+/);
});

// Root reads a file whatever its mode, and Windows has no such mode.
const noModes = process.platform === "win32" || process.getuid?.() === 0;

function closed(dir: string, rel: string): void {
  const file = path.join(dir, rel);
  fs.chmodSync(file, 0);
  // The directory goes with its files whatever their modes.
}

test("a live ledger that cannot be read is refused by every form and blocks the gates", { skip: noModes }, (t) => {
  const dir = filed(t);
  writeFile(dir, LEDGER, LIVE);
  closed(dir, LEDGER);
  refused(dir, /cannot read \.ai\/workspace\/tasks\/T-1\/findings: /);
  assert.throws(() => run(dir, "T-1"), /cannot read \.ai\/workspace\/tasks\/T-1\/findings: /);
  assert.throws(() => run(dir, "T-1", "--blocking"), /cannot read \.ai\/workspace\/tasks\/T-1\/findings: /);
  assert.equal(blockingFindings(coreCtx(dir), "T-1").length, 1);
});

test("a journal that cannot be imported is refused", { skip: noModes }, (t) => {
  const dir = filed(t);
  writeFile(dir, ".ai/runtime/extract.jsonl", stored(1));
  closed(dir, ".ai/runtime/extract.jsonl");
  refused(dir, /cannot read \.ai\/runtime\/jig\.db: .*extract\.jsonl/);
});

test("finding add never replaces a ledger it could not read", { skip: noModes }, async (t) => {
  const dir = filed(t);
  writeFile(dir, LEDGER, finding("F1", "P1", "open", "-", "kept"));
  closed(dir, LEDGER);
  await assert.rejects(taskFinding(coreCtx(dir), ["add", "T-1", "--severity", "P2", "--where", "-", "--summary", "new"], quiet, quiet));
  fs.chmodSync(path.join(dir, LEDGER), 0o644);
  assert.equal(readFile(dir, LEDGER), finding("F1", "P1", "open", "-", "kept"));
});

test("housekeeping says why it filed no sweep over a store it cannot read", async (t) => {
  const dir = damaged(t);
  let err = "";
  await fileSweep(coreCtx(dir), false, { out: quiet, err: (s) => void (err += s) });
  assert.match(err, /no findings sweep was filed: cannot read \.ai\/runtime\/jig\.db: .+/);
});

test("jig metrics says a ledger it cannot read, and calls no first round clean over it", { skip: noModes }, async (t) => {
  const dir = filed(t);
  writeFile(dir, LEDGER, LIVE);
  closed(dir, LEDGER);
  const data = await metricsData(coreCtx(dir), {});
  const task = (data["tasks"] as Array<Record<string, any>>)[0] as Record<string, any>;
  assert.equal(task["first_review_findings"], null);
  assert.equal(task["missing"]["findings"], "the findings ledger could not be read");
  assert.match(metricsText(data), / {2}findings - {2}/);
});

test("finding set over a ledger it cannot read says so, not that the finding is unknown", { skip: noModes }, async (t) => {
  const dir = filed(t);
  writeFile(dir, LEDGER, LIVE);
  closed(dir, LEDGER);
  await assert.rejects(taskFinding(coreCtx(dir), ["set", "T-1", "F1", "closed"], quiet, quiet), /cannot read \.ai\/workspace\/tasks\/T-1\/findings: /);
});

test("the gate's refusal over a ledger it cannot read names the file, the cause and the way out", { skip: noModes }, (t) => {
  const dir = filed(t);
  writeFile(dir, LEDGER, LIVE);
  closed(dir, LEDGER);
  assert.equal(
    blockingMessage("T-1", blockingFindings(coreCtx(dir), "T-1")),
    "the findings ledger cannot be read, so nothing says that no finding blocks: .ai/workspace/tasks/T-1/findings: EACCES: permission denied; make the file readable, then run the command again",
  );
});
