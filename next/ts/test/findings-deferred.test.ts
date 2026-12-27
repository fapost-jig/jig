// `jig task finding set` and `jig task findings --deferred` through the core (convention-test-layers, layer 2): which finding may be
// deferred or reopened, what a deferral or a dismissal leaves of a current review receipt, and the list across tasks
// (adr-20261217-only-p0-and-p1-block-a-ship). The decisions on data are findings-policy.test.ts; the deferral a ship makes is
// ship-deferral.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskFindings } from "../src/core/task/findings.ts";
import { coreCtx, git, readFile, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { DAY, LEDGER, check, finding, receiptRepo, setFinding } from "./receipt-kit.ts";

/** A repository with the tasks T-1 and T-2 filed. */
const filed = repoOnce("findings-filed", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  for (const id of ["T-1", "T-2"]) writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T2\nstatus: active\ncreated_at: ${DAY}\n`);
  return dir;
});
const rows = (dir: string): string[] => readFile(dir, LEDGER).split("\n").filter((l) => l !== "");

test("finding set deferred is refused for a P0 and a P1, accepted for a P2 and a P3, and a deferred finding can be fixed or opened", async (t) => {
  const dir = filed(t);
  const all = ["P0", "P1", "P2", "P3"].map((sev, i) => finding(`F${i + 1}`, sev, "open", "-", `s ${sev}`)).join("");
  writeFile(dir, LEDGER, all);
  assert.match(await setFinding(dir, "F1", "deferred"), /F1 is a P0; only a P2 or P3 is deferred/);
  assert.match(await setFinding(dir, "F2", "deferred"), /F2 is a P1; only a P2 or P3 is deferred/);
  assert.match(await setFinding(dir, "F4", "later"), /expected open\|fixed\|closed\|dismissed\|deferred/);
  assert.equal(readFile(dir, LEDGER), all);
  assert.equal(await setFinding(dir, "F3", "deferred", "--reason", "later, with the sweep"), "");
  assert.equal(await setFinding(dir, "F4", "deferred"), "");
  assert.deepEqual(rows(dir).slice(2), [`F3\tP2\tdeferred\t-\ts P2\t${DAY}\tlater, with the sweep\t\t`, `F4\tP3\tdeferred\t-\ts P3\t${DAY}\t\t\t`]);
  // Not resolved: any status may follow, a reopening needs no reason.
  assert.equal(await setFinding(dir, "F3", "fixed"), "");
  assert.equal(await setFinding(dir, "F4", "open"), "");
  assert.deepEqual(rows(dir).slice(2).map((l) => l.split("\t")[2]), ["fixed", "open"]);
});

test("a resolved P2 stays resolved, a resolved P1 is reopened only with its reason, and a reason on an open finding is refused", async (t) => {
  const dir = filed(t);
  const resolved = finding("F1", "P2", "closed", "-", "minor") + finding("F2", "P1", "closed", "-", "serious");
  writeFile(dir, LEDGER, resolved);
  assert.match(await setFinding(dir, "F1", "open"), /F1 is a closed P2; a resolved P2 or P3 is not reopened/);
  assert.match(await setFinding(dir, "F2", "open"), /requires --reason/);
  assert.equal(readFile(dir, LEDGER), resolved);
  assert.equal(await setFinding(dir, "F2", "open", "--reason", "the fix regressed: x fails again"), "");
  assert.equal(rows(dir)[1], `F2\tP1\topen\t-\tserious\t${DAY}\tthe fix regressed: x fails again\t\t`);
  assert.match(await setFinding(dir, "F2", "open", "--reason", "again"), /--reason is only valid with dismissed$/);
});

test("a P2 or P3 dismissed or deferred while the receipt is current leaves it current; a dismissed P1 and a stale receipt do not", async (t) => {
  const dir = await receiptRepo({ reviewed: true, ledger: finding("F1", "P2", "open", "-", "a") + finding("F2", "P3", "open", "-", "b") + finding("F3", "P1", "open", "-", "c") + finding("F4", "P2", "open", "-", "d") })(t);
  assert.equal(await setFinding(dir, "F1", "deferred"), "");
  assert.equal(await setFinding(dir, "F2", "dismissed", "--reason", "out of scope: the parser is another task's"), "");
  assert.deepEqual(await check(dir), { code: 0, out: "receipt: current" });
  // A P1 is the person's to dismiss: the receipt is not pinned again, and the next review signs again.
  assert.equal(await setFinding(dir, "F3", "dismissed", "--reason", "the person said so"), "");
  const stale = { code: 1, out: `receipt: stale (findings, reviewed ${DAY})` };
  assert.deepEqual(await check(dir), stale);
  assert.equal(await setFinding(dir, "F4", "deferred"), "");
  assert.deepEqual(await check(dir), stale);
});

test("task findings --deferred lists the deferred findings of live tasks and of the journal, the live ledger winning", (t) => {
  const dir = filed(t);
  writeFile(dir, ".ai/workspace/tasks/T-2/findings", finding("F1", "P2", "deferred", "src/x.ts:9", "live deferred") + finding("F2", "P3", "open", "-", "live open"));
  writeFile(dir, LEDGER, finding("F1", "P2", "fixed", "src/y.ts", "now fixed live"));
  const line = (task: string, id: string, status: string, where: string, summary: string): string =>
    `${JSON.stringify({ v: 1, kind: "finding", at: "2026-11-21T10:00:00Z", task, finding: id, severity: "P2", status, where, summary, date: "2026-11-20", reason: null, finder: null, finder_source: "not recorded" })}\n`;
  writeFile(
    dir,
    ".ai/runtime/extract.jsonl",
    line("old", "F2", "deferred", "src/z.ts:3", "closed task, deferred") +
      line("old", "F1", "fixed", "src/z.ts", "closed task, fixed") +
      // The live ledger of T-1 says fixed: the journal's stale `deferred` loses.
      line("T-1", "F1", "deferred", "src/y.ts", "now fixed live"),
  );
  const quiet = (): void => undefined;
  assert.deepEqual(taskFindings(coreCtx(dir), ["--deferred"], quiet), { out: "T-2 F1 P2 src/x.ts:9 live deferred\nold F2 P2 src/z.ts:3 closed task, deferred\ndeferred: 2\n", rc: 0 });
  assert.throws(() => taskFindings(coreCtx(dir), ["--deferred", "x"], quiet), /--deferred takes no other argument: x/);
});
