// Who found a finding and in which review round (task metrics-finding-finder): the two trailing fields of the findings ledger
// (8 = finder, 9 = round), `finding add --found-by` and its inference from the autopilot journal, the rewriters that keep the
// fields, `jig task findings`, the `finding` row of the metrics store, and `findings.by_finder` / `findings.items` of
// `jig metrics --json`. The ledger and the journal are written by hand where a scenario needs a line Jig no longer writes.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { SCHEMA_VERSION, withStore } from "../src/core/metrics/store.ts";
import { setConfig } from "./config-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { roundSource } from "../src/core/metrics/marks.ts";
import { iso, storeLines } from "./metrics-helpers.ts";
import { shipSetup } from "./task-prdo-helpers.ts";
import { SHIP } from "./task-staging-helpers.ts";
import { fixtureTask, installed, PATH_NO_JIG } from "./status-head-helpers.ts";
import { git, jig, jigTask, ok, taskDir, taskProject, writeFile } from "./task-helpers.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const LEDGER = ".ai/workspace/tasks/T-1/findings";
const JOURNAL = ".ai/runtime/extract.jsonl";
const EXPECTED_FOUND_BY = "review|verify|ci|pull-request|after-merge";

const ledgerFile = (dir: string, id = "T-1"): string => path.join(taskDir(dir, id), "findings");
const ledgerLines = (dir: string, id = "T-1"): string[] => fs.readFileSync(ledgerFile(dir, id), "utf8").split("\n").filter((l) => l !== "");
const lastFields = (dir: string, id = "T-1"): string[] => (ledgerLines(dir, id).at(-1) as string).split("\t");

/** An autopilot journal of the given events, `[seconds after the start, event, text]` each. */
function writeJournal(dir: string, id: string, events: ReadonlyArray<readonly [number, string, string]>): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/autopilot`, events.map(([s, e, x]) => tab(iso(s), e, x)).join(""));
}

const add = (dir: string, extra: readonly string[] = [], id = "T-1") =>
  jigTask(dir, ["finding", "add", id, "--severity", "P2", "--where", "a.ts:1", "--summary", "s", ...extra]);

async function filed(t: TestContext, ...ids: string[]): Promise<string> {
  const dir = taskProject(t);
  for (const id of ids.length === 0 ? ["T-1"] : ids) await ok(dir, ["task", "new", id]);
  return dir;
}

test("finding add --found-by writes the finder and the round; a bad word or a missing value is refused and the ledger is untouched", async (t) => {
  const dir = await filed(t);
  writeJournal(dir, "T-1", [[0, "start", "attended"], [60, "stage", "implement"], [120, "stage", "review"]]);
  const r = await add(dir, ["--found-by", "ci"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "F1\n");
  const f = lastFields(dir);
  assert.equal(f.length, 9);
  assert.deepEqual(f.slice(0, 3).concat(f.slice(7)), ["F1", "P2", "open", "ci", "1"]);
  const before = fs.readFileSync(ledgerFile(dir), "utf8");
  const bad = await add(dir, ["--found-by", "nope"]);
  assert.equal(bad.code, 1);
  assert.ok(bad.err.includes(`task finding add: invalid --found-by: nope (expected ${EXPECTED_FOUND_BY})`), bad.err);
  const none = await jigTask(dir, ["finding", "add", "T-1", "--severity", "P2", "--where", "-", "--summary", "s", "--found-by"]);
  assert.equal(none.code, 1);
  assert.ok(none.err.includes("task finding add: --found-by requires a value"), none.err);
  assert.equal(fs.readFileSync(ledgerFile(dir), "utf8"), before);
  // A refusal on a task with no ledger yet creates none.
  const clean = await filed(t);
  assert.equal((await add(clean, ["--found-by", "nope"])).code, 1);
  assert.equal(fs.existsSync(ledgerFile(clean)), false);
});

test("without --found-by the finder is the stage the autopilot run is in, the round the review stages entered so far", async (t) => {
  const dir = await filed(t);
  const run = (...rest: Array<readonly [number, string, string]>): Array<readonly [number, string, string]> => [[0, "start", "attended"], ...rest];
  const cases: Array<{ name: string; journal: Array<readonly [number, string, string]> | null; finder: string; round: string }> = [
    { name: "no journal", journal: null, finder: "", round: "" },
    { name: "implement, no review yet", journal: run([10, "stage", "implement"]), finder: "", round: "0" },
    { name: "in review", journal: run([10, "stage", "implement"], [20, "stage", "review"]), finder: "review", round: "1" },
    { name: "second review", journal: run([10, "stage", "review"], [20, "stage", "implement"], [30, "stage", "review"]), finder: "review", round: "2" },
    { name: "architecture review", journal: run([10, "stage", "architecture-review"]), finder: "review", round: "1" },
    { name: "independent review", journal: run([10, "stage", "independent-review"]), finder: "review", round: "1" },
    { name: "verify after a review", journal: run([10, "stage", "review"], [20, "stage", "verify"]), finder: "verify", round: "1" },
    { name: "the run ended after review", journal: run([10, "stage", "review"], [20, "end", "done"]), finder: "", round: "1" },
    { name: "the run was handed over after review", journal: run([10, "stage", "review"], [20, "handover", "person"]), finder: "", round: "1" },
    { name: "only the last run counts", journal: [...run([10, "stage", "review"], [20, "stage", "review"], [30, "end", ""]), ...run([40, "stage", "implement"])], finder: "", round: "0" },
  ];
  for (const c of cases) {
    if (c.journal === null) fs.rmSync(path.join(taskDir(dir, "T-1"), "autopilot"), { force: true });
    else writeJournal(dir, "T-1", c.journal);
    const r = await add(dir);
    assert.equal(r.code, 0, `${c.name}: ${r.err}`);
    const f = lastFields(dir);
    assert.deepEqual([f[7], f[8]], [c.finder, c.round], c.name);
  }
});

test("finding set keeps fields 8 and 9, and a line of seven fields stays seven", async (t) => {
  const dir = await filed(t);
  writeFile(dir, LEDGER, tab("F1", "P1", "open", "a.ts:1", "one", "2026-11-27", "", "verify", "2") + tab("F2", "P1", "open", "b.ts", "two", "2026-11-27", ""));
  await ok(dir, ["task", "finding", "set", "T-1", "F1", "fixed"]);
  await ok(dir, ["task", "finding", "set", "T-1", "F2", "fixed"]);
  const [a, b] = ledgerLines(dir).map((l) => l.split("\t")) as [string[], string[]];
  assert.deepEqual([a[2], a[7], a[8], a.length], ["fixed", "verify", "2", 9]);
  assert.deepEqual([b[2], b.length], ["fixed", 7]);
});

test("a ship's deferral of the open P2 and P3 keeps fields 8 and 9", async (t) => {
  const s = await shipSetup(t, "pr");
  writeFile(s.dir, LEDGER, tab("F1", "P2", "open", "a.sh:1", "one", "2026-11-27", "", "review", "1") + tab("F2", "P3", "open", "-", "two", "2026-11-27", ""));
  writeFile(s.dir, "body.txt", "Body of the pull request.\n");
  const r = await s.run(...SHIP, "--body-file", "body.txt");
  assert.equal(r.code, 0, r.all);
  const [a, b] = fs.readFileSync(path.join(s.dir, LEDGER), "utf8").split("\n").filter((l) => l !== "").map((l) => l.split("\t")) as [string[], string[]];
  assert.deepEqual([a[2], a[7], a[8], a.length], ["deferred", "review", "1", 9]);
  assert.deepEqual([b[2], b.length], ["deferred", 7]);
});

test("jig task findings names the finder and the round before the reason, and a line without them prints as before", async (t) => {
  const dir = await filed(t);
  writeFile(
    dir,
    LEDGER,
    tab("F1", "P1", "open", "a.ts:1", "one", "2026-11-27", "", "review", "1") +
      tab("F2", "P2", "open", "-", "two", "2026-11-27", "", "verify", "") +
      tab("F3", "P2", "open", "-", "three", "2026-11-27", "") +
      tab("F4", "P3", "dismissed", "x", "four", "2026-11-27", "why", "ci", "2") +
      tab("F5", "P3", "open", "-", "five", "2026-11-27", "", "", "0") +
      tab("F6", "P3", "open", "-", "six", "2026-11-27", "", "", ""),
  );
  const r = await jigTask(dir, ["findings", "T-1"]);
  assert.equal(r.code, 0, r.err);
  const lines = r.out.split("\n");
  assert.equal(lines[0], "F1 P1 open a.ts:1 one 2026-11-27 found_by=review round=1");
  assert.equal(lines[1], "F2 P2 open - two 2026-11-27 found_by=verify");
  assert.equal(lines[2], "F3 P2 open - three 2026-11-27");
  assert.equal(lines[3], "F4 P3 dismissed x four 2026-11-27 found_by=ci round=2 reason=why");
  assert.equal(lines[4], "F5 P3 open - five 2026-11-27 round=0");
  assert.equal(lines[5], "F6 P3 open - six 2026-11-27");
});

const REASONS = {
  finderOld: "recorded before Jig kept who found a finding",
  finderNone: "nobody said who found it: no --found-by, and no review or verify stage was in progress",
  roundOld: "recorded before Jig kept the review round",
  roundNone: "the task had neither an autopilot run nor stage marks when the finding was recorded",
};

/** A project whose consolidated task `landed` is merged, so the next housekeeping run purges it; its run entered one review. */
async function landed(t: TestContext): Promise<string> {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  commitFile(new Clock(), dir, "ff.txt", "ff\n", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  fixtureTask(dir, "landed", "ff-merged", "consolidated", "class:T1", "knowledge_consolidated:true");
  const ws = ".ai/workspace/tasks/landed";
  writeFile(dir, `${ws}/autopilot`, [tab(iso(0), "start", "unattended"), tab(iso(100), "stage", "review"), tab(iso(160), "end", "")].join(""));
  writeFile(
    dir,
    `${ws}/findings`,
    tab("F1", "P1", "fixed", "a.ts:1", "first", "2026-11-27", "", "review", "1") +
      tab("F2", "P3", "open", "-", "second", "2026-11-27", "") +
      tab("F3", "P2", "closed", "-", "third", "2026-11-27", "", "", ""),
  );
  return dir;
}

test("recordTask writes the finder, the round and where each came from, each reason when one is not known; the store schema stays 1", async (t) => {
  const dir = await landed(t);
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "landed", "state")), "the workspace was moved");
  const rows = storeLines(dir).filter((l) => l.kind === "finding");
  const base = { v: 1, kind: "finding", at: undefined, task: "landed", reason: null };
  assert.deepEqual(
    rows.map((l) => ({ ...l, at: undefined })),
    [
      { ...base, finding: "F1", severity: "P1", status: "fixed", where: "a.ts:1", summary: "first", date: "2026-11-27", finder: "review", finder_source: "the findings ledger", round: 1, round_source: "the autopilot journal" },
      { ...base, finding: "F2", severity: "P3", status: "open", where: null, summary: "second", date: "2026-11-27", finder: null, finder_source: REASONS.finderOld, round: null, round_source: REASONS.roundOld },
      { ...base, finding: "F3", severity: "P2", status: "closed", where: null, summary: "third", date: "2026-11-27", finder: null, finder_source: REASONS.finderNone, round: null, round_source: REASONS.roundNone },
    ],
  );
  assert.equal(SCHEMA_VERSION, 1);
  // `round` has no column: it rides in `extra`. The `task` row keeps its findings group in its columns.
  const ctx = { root: dir, clock: fixedClock(0) };
  const cols = withStore(ctx, (db) => ({
    columns: (db.prepare("PRAGMA table_info(finding)").all() as Array<{ name: string }>).map((c) => c.name),
    task: db.prepare("SELECT findings_p1, findings_p3, extra FROM task WHERE task = 'landed'").get() as { findings_p1: number | null; findings_p3: number | null; extra: string | null },
  }));
  assert.ok(cols !== undefined);
  assert.ok(!cols.columns.includes("round") && !cols.columns.includes("round_source"), cols.columns.join(","));
  assert.deepEqual([cols.task.findings_p1, cols.task.findings_p3], [1, 1]);
  assert.ok(cols.task.extra === null || !cols.task.extra.includes("by_severity"), String(cols.task.extra));
});

/** `jig metrics --json --task <id>`: the `findings` of the task. */
async function findingsOf(dir: string, id: string): Promise<{ by_finder: Record<string, number>; items: Array<Record<string, unknown>>; by_severity: unknown }> {
  const r = await jig(dir, ["metrics", "--json", "--task", id]);
  assert.equal(r.code, 0, r.err);
  const tasks = (JSON.parse(r.out) as { data: { tasks: Array<{ findings: never }> } }).data.tasks;
  return tasks[0]?.findings as never;
}

const SIX = (o: Record<string, number>): Record<string, number> => ({ review: 0, verify: 0, ci: 0, "pull-request": 0, "after-merge": 0, unknown: 0, ...o });

test("jig metrics --json: a live task's findings carry by_finder and items from its ledger, in the order of the F numbers", async (t) => {
  const dir = await filed(t, "T-1", "T-2", "T-3");
  writeJournal(dir, "T-1", [[0, "start", "attended"], [10, "stage", "review"], [20, "stage", "implement"], [30, "stage", "review"]]);
  writeFile(
    dir,
    LEDGER,
    tab("F10", "P3", "open", "-", "ten", "2026-11-27", "", "ci", "2") +
      tab("F2", "P2", "fixed", "-", "two", "2026-11-27", "") +
      tab("F1", "P1", "closed", "a.ts:1", "one", "2026-11-27", "", "review", "1") +
      tab("F3", "P2", "open", "-", "three", "2026-11-27", "", "", ""),
  );
  const f = await findingsOf(dir, "T-1");
  assert.deepEqual(f.by_finder, SIX({ review: 1, ci: 1, unknown: 2 }));
  assert.deepEqual(f.items, [
    { finding: "F1", severity: "P1", status: "closed", finder: "review", round: 1, missing: {} },
    { finding: "F2", severity: "P2", status: "fixed", finder: null, round: null, missing: { finder: REASONS.finderOld, round: REASONS.roundOld } },
    { finding: "F3", severity: "P2", status: "open", finder: null, round: null, missing: { finder: REASONS.finderNone, round: REASONS.roundNone } },
    { finding: "F10", severity: "P3", status: "open", finder: "ci", round: 2, missing: {} },
  ]);
  assert.deepEqual(f.by_severity, { P0: 0, P1: 1, P2: 2, P3: 1 });
  // A finding added after the run's end, without --found-by, has no finder; the run still gives its round.
  writeJournal(dir, "T-2", [[0, "start", "attended"], [10, "stage", "review"], [20, "end", "done"]]);
  await ok(dir, ["task", "finding", "add", "T-2", "--severity", "P2", "--where", "-", "--summary", "late"]);
  const late = await findingsOf(dir, "T-2");
  assert.deepEqual(late.by_finder, SIX({ unknown: 1 }));
  assert.deepEqual(late.items, [{ finding: "F1", severity: "P2", status: "open", finder: null, round: 1, missing: { finder: REASONS.finderNone } }]);
  // A task with no autopilot run: no finder, no round.
  await ok(dir, ["task", "finding", "add", "T-3", "--severity", "P2", "--where", "-", "--summary", "by hand"]);
  const bare = await findingsOf(dir, "T-3");
  assert.deepEqual(bare.items, [{ finding: "F1", severity: "P2", status: "open", finder: null, round: null, missing: { finder: REASONS.finderNone, round: REASONS.roundNone } }]);
  // A task without a ledger still has the keys.
  const empty = await filed(t);
  const none = await findingsOf(empty, "T-1");
  assert.deepEqual([none.by_finder, none.items], [SIX({}), []]);
});

const CLOSED_TASK = {
  v: 1, kind: "task", at: "2026-12-03T10:00:00Z", task: "old-1", class: "T1", depth: "full", route: ["analyze", "implement", "verify", "consolidate"], status: "consolidated", created: "2026-12-01",
  autopilot: null, stages: [], seconds: { total: null, waiting_person: null, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: null,
  findings: { by_severity: { P0: 0, P1: 0, P2: 3, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 3, dismissed: 0 } }, gate: null,
  change: null, pr_url: null, tokens: null, missing: {},
};
const finding = (over: Record<string, unknown>): Record<string, unknown> => ({
  v: 1, kind: "finding", at: "2026-12-03T10:00:00Z", task: "old-1", finding: "F1", severity: "P2", status: "closed", where: "x.ts:1", summary: "s", date: "2026-12-02", reason: null, finder: null, finder_source: "not recorded", ...over,
});

test("jig metrics --json: a closed task's findings come from its rows in the store, the later row of a finding winning", async (t) => {
  const dir = await filed(t);
  writeFile(
    dir,
    JOURNAL,
    [
      CLOSED_TASK,
      finding({ at: "2026-12-03T10:00:00Z", finding: "F1" }),
      finding({ at: "2026-12-03T11:00:00Z", finding: "F1", finder: "verify", finder_source: "the findings ledger", round: 2, round_source: "the autopilot journal" }),
      finding({ finding: "F2", severity: "P1" }),
      finding({ finding: "F10", severity: "P3", finder: "ci", finder_source: "the findings ledger", round: null, round_source: REASONS.roundNone }),
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
  );
  const f = await findingsOf(dir, "old-1");
  assert.deepEqual(f.by_finder, SIX({ verify: 1, ci: 1, unknown: 1 }));
  assert.deepEqual(f.items, [
    { finding: "F1", severity: "P2", status: "closed", finder: "verify", round: 2, missing: {} },
    { finding: "F2", severity: "P1", status: "closed", finder: null, round: null, missing: { finder: "not recorded", round: "not recorded" } },
    { finding: "F10", severity: "P3", status: "closed", finder: "ci", round: null, missing: { round: REASONS.roundNone } },
  ]);
  assert.deepEqual(f.by_severity, CLOSED_TASK.findings.by_severity);
});

test("without a run, the finder is the stage the stage marks have in progress and the round the reviews they entered; the source says so", async (t) => {
  const dir = await filed(t);
  const marks = (...events: Array<readonly [number, string, string]>): void => writeFile(dir, ".ai/workspace/tasks/T-1/stages", events.map(([s, e, x]) => tab(iso(s), e, x)).join(""));
  const cases: Array<{ name: string; marks: Array<readonly [number, string, string]>; finder: string; round: string }> = [
    { name: "implement, no review yet", marks: [[0, "stage", "implement"]], finder: "", round: "0" },
    { name: "in review", marks: [[0, "stage", "implement"], [10, "stage", "review"]], finder: "review", round: "1" },
    { name: "verify after a review", marks: [[0, "stage", "review"], [10, "stage", "implement"], [20, "stage", "review"], [30, "stage", "verify"]], finder: "verify", round: "2" },
    { name: "a ship ended the marks", marks: [[0, "stage", "review"], [10, "end", ""]], finder: "", round: "1" },
  ];
  for (const c of cases) {
    marks(...c.marks);
    const r = await add(dir);
    assert.equal(r.code, 0, `${c.name}: ${r.err}`);
    const f = lastFields(dir);
    assert.deepEqual([f[7], f[8]], [c.finder, c.round], c.name);
  }
  const ctx = { root: dir, clock: { epoch: () => 0 } };
  assert.equal(roundSource(ctx, "T-1"), "the stage marks");
  // A run, once there is one, is the source; with neither the round is not known.
  writeJournal(dir, "T-1", [[0, "start", "attended"]]);
  assert.equal(roundSource(ctx, "T-1"), "the autopilot journal");
  const bare = await filed(t);
  fs.rmSync(path.join(taskDir(bare, "T-1"), "stages"), { force: true });
  await add(bare);
  assert.deepEqual([lastFields(bare)[7], lastFields(bare)[8]], ["", ""]);
  const m = await jig(bare, ["metrics", "--json", "--task", "T-1"]);
  const item = (JSON.parse(m.out) as { data: { tasks: Array<{ findings: { items: Array<{ missing: Record<string, string> }> } }> } }).data.tasks[0]?.findings.items[0];
  assert.equal(item?.missing["round"], "the task had neither an autopilot run nor stage marks when the finding was recorded");
  assert.equal(item?.missing["finder"], "nobody said who found it: no --found-by, and no review or verify stage was in progress");
});

test("recordTask names the stage marks as the source of a round when the task had no run", async (t) => {
  const dir = await landed(t);
  const ws = path.join(dir, ".ai", "workspace", "tasks", "landed");
  fs.rmSync(path.join(ws, "autopilot"));
  fs.writeFileSync(path.join(ws, "stages"), tab(iso(0), "stage", "implement") + tab(iso(100), "stage", "review") + tab(iso(160), "end", ""));
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  const rows = storeLines(dir).filter((l) => l.kind === "finding");
  assert.deepEqual(rows.filter((l) => l["round"] === 1).map((l) => [l["finding"], l["round_source"]]), [["F1", "the stage marks"]]);
});
