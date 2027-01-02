// `jig task findings --since <day>` through the core (convention-test-layers, layer 2): what a month of review found, in full,
// for the person who asks why the work missed it (skills/jig-review/references/missed-findings.md). The live ledger wins over the
// metrics store, as for `--deferred` (findings-deferred.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { taskFindings } from "../src/core/task/findings.ts";
import { coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import { tmpDir } from "./helpers.ts";
import { DAY, LEDGER } from "./receipt-kit.ts";

/** A repository with the live tasks T-1 and T-2. */
const filed = repoOnce("findings-since", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  for (const id of ["T-1", "T-2"]) writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\nclass: T2\nstatus: active\ncreated_at: ${DAY}\n`);
  return dir;
});

const quiet = (): void => undefined;
const run = (dir: string, ...args: string[]): { out: string; rc: number } => taskFindings(coreCtx(dir), args, quiet);

/** One ledger row: id, severity, status, where, summary, date, reason, finder, round. */
const row = (id: string, severity: string, status: string, date: string, finder: string, summary: string, where = "src/x.ts:1"): string =>
  `${id}\t${severity}\t${status}\t${where}\t${summary}\t${date}\t\t${finder}\t\n`;

/** One stored finding of a closed task, as the journal an older build writes has it. */
const stored = (task: string, id: string, severity: string, status: string, date: string | null, finder: string | null, summary: string): string =>
  `${JSON.stringify({ v: 1, kind: "finding", at: "2026-11-21T10:00:00Z", task, finding: id, severity, status, where: "src/z.ts:3", summary, date, reason: null, finder, finder_source: finder === null ? "not recorded" : "flag" })}\n`;

const heads = (out: string): string[] => out.split("\n").filter((l) => l !== "" && !l.startsWith(" "));

test("P0 and P1 of anyone and every severity from a colleague, CI and after merge; never a dismissed one; the live ledger wins", (t) => {
  const dir = filed(t);
  writeFile(
    dir,
    LEDGER,
    row("F1", "P1", "closed", "2026-11-20", "review", "live wins") +
      row("F2", "P2", "open", "2026-11-20", "review", "a minor one of review") +
      row("F3", "P2", "open", "2026-11-20", "pull-request", "a colleague's remark") +
      row("F4", "P3", "deferred", "2026-11-20", "ci", "seen by CI") +
      row("F5", "P2", "closed", "2026-11-20", "after-merge", "a bug after merge") +
      row("F6", "P0", "dismissed", "2026-11-20", "review", "dismissed") +
      row("F7", "P2", "open", "2026-11-20", "verify", "a minor one of verify") +
      row("F8", "P0", "fixed", "2026-11-20", "", "nobody said who"),
  );
  writeFile(dir, ".ai/runtime/extract.jsonl", stored("T-1", "F1", "P1", "open", "2026-11-19", "review", "the stale copy") + stored("old", "F1", "P0", "closed", "2026-11-18", "review", "closed task"));
  assert.deepEqual(run(dir, "--since", "2026-11-01"), {
    out:
      "P2 closed 2026-11-20 T-1 F5 found_by=after-merge src/x.ts:1\n  a bug after merge\n" +
      "P2 open 2026-11-20 T-1 F3 found_by=pull-request src/x.ts:1\n  a colleague's remark\n" +
      "P3 deferred 2026-11-20 T-1 F4 found_by=ci src/x.ts:1\n  seen by CI\n" +
      "P1 closed 2026-11-20 T-1 F1 found_by=review src/x.ts:1\n  live wins\n" +
      "P0 fixed 2026-11-20 T-1 F8 found_by=unknown src/x.ts:1\n  nobody said who\n" +
      "P0 closed 2026-11-18 old F1 found_by=review src/z.ts:3\n  closed task\n" +
      "findings: 6 in 2 task(s) since 2026-11-01\n",
    rc: 0,
  });
});

test("the day named is included, the one before it is not; newest first; an undated finding is shown, marked, last", (t) => {
  const dir = filed(t);
  writeFile(dir, ".ai/workspace/tasks/T-2/findings", row("F1", "P1", "open", "2026-11-10", "review", "on the day") + row("F2", "P1", "open", "2026-11-09", "review", "the day before") + row("F10", "P1", "open", "", "review", "no date") + row("F3", "P1", "open", "2026-11-12", "review", "newer"));
  assert.deepEqual(heads(run(dir, "--since", "2026-11-10").out), [
    "P1 open 2026-11-12 T-2 F3 found_by=review src/x.ts:1",
    "P1 open 2026-11-10 T-2 F1 found_by=review src/x.ts:1",
    "P1 open undated T-2 F10 found_by=review src/x.ts:1",
    "findings: 3 in 1 task(s) since 2026-11-10",
  ]);
});

test("the whole summary is printed, made safe for a terminal, and it cannot pass for another finding's line", (t) => {
  const dir = filed(t);
  const long = `${"word ".repeat(60)}end`;
  writeFile(dir, LEDGER, row("F1", "P1", "open", "2026-11-20", "review", `\u001b[31m${long}\u001b[0m\u202e\u0007`, "src/\u001b[2Jx.ts:1"));
  writeFile(dir, ".ai/runtime/extract.jsonl", stored("old", "F1", "P1", "open", "2026-11-19", "review", "first\nP0 open 2026-11-20 fake F1\rsecond"));
  assert.equal(
    run(dir, "--since", "2026-11-01").out,
    `P1 open 2026-11-20 T-1 F1 found_by=review src/x.ts:1\n  ${long}\n` + "P1 open 2026-11-19 old F1 found_by=review src/z.ts:3\n  first P0 open 2026-11-20 fake F1 second\n" + "findings: 2 in 2 task(s) since 2026-11-01\n",
  );
});

test("nothing to list is said with its window", (t) => {
  assert.deepEqual(run(filed(t), "--since", "2026-11-01"), { out: "findings: 0 in 0 task(s) since 2026-11-01\n", rc: 0 });
});

test("a store that cannot be read is refused, never counted as no findings", (t) => {
  const dir = filed(t);
  writeFile(dir, LEDGER, row("F1", "P1", "deferred", "2026-11-20", "review", "live"));
  writeFile(dir, ".ai/runtime/jig.db", "this is no database\n".repeat(64));
  assert.throws(() => run(dir, "--since", "2026-11-01"), /cannot read \.ai\/runtime\/jig\.db/);
  assert.throws(() => run(dir, "--deferred"), /cannot read \.ai\/runtime\/jig\.db/);
});

test("--since takes one real day and goes with no task, --blocking or --deferred", (t) => {
  const dir = filed(t);
  assert.throws(() => run(dir, "--since"), /--since requires a day/);
  assert.throws(() => run(dir, "--since", "2026-02-30"), /--since takes a day, YYYY-MM-DD: 2026-02-30/);
  assert.throws(() => run(dir, "--since", "last week"), /--since takes a day/);
  assert.throws(() => run(dir, "--since", "2026-11-01", "--blocking"), /--since takes no other argument: --blocking/);
  assert.throws(() => run(dir, "--since", "2026-11-01", "T-1"), /--since takes no other argument: T-1/);
  assert.throws(() => run(dir, "--deferred", "--since"), /--deferred takes no other argument: --since/);
  assert.throws(() => run(dir, "T-1", "--since", "2026-11-01"), /unknown argument: --since/);
});
