// What `jig metrics` answers from the metrics store beyond the workspaces (core/metrics/report.ts; convention-test-layers,
// layer 2): the reviews and the CI a closed task's line holds, the lines of the old journal that cannot be placed, a store of a
// newer schema, and the ships of a task with the cost after its pull request, as data and as the text a person reads. The core's
// `metricsData` and `metricsText` are called; the journal and the workspaces are written by hand, so every number of an
// expectation is one a person can check against them. The rest of the report is metrics-report.test.ts.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fixedClock } from "../src/core/clock.ts";
import { JigError } from "../src/core/errors.ts";
import { metricsData, metricsText, toJson } from "../src/core/metrics/report.ts";
import { withStore } from "../src/core/metrics/store.ts";
import { tmpDir } from "./helpers.ts";
import { commitAll, coreCtx, git, repoOnce, writeFile } from "./kit.ts";
import type { TestCtx } from "./kit.ts";
import { iso } from "./metrics-helpers.ts";

const sonnet = (o: Record<string, number>): Record<string, unknown> => ({ model: "claude-sonnet-5-5", speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });
const haiku = (o: Record<string, number>): Record<string, unknown> => ({ model: "claude-haiku-4-5", speed: "standard", messages: 1, input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, ...o });

const JOURNAL = ".ai/runtime/extract.jsonl";

const STAGE_IMPLEMENT = { v: 1, kind: "stage", at: iso(180), task: "T-1", stage: "implement", from: iso(60), to: iso(180), seconds: 120, tokens: [sonnet({ messages: 2, input: 1e6, output: 1e5, cache_read: 2e6, cache_write_5m: 4e5, cache_write_1h: 1e5 })], tokens_source: "claude-code: 2 transcripts" };
const STAGE_REVIEW = { v: 1, kind: "stage", at: iso(240), task: "T-1", stage: "review", from: iso(180), to: iso(240), seconds: 60, tokens: [haiku({ input: 1e6, output: 1e6 })], tokens_source: "claude-code: 1 transcript" };
const OLD_AUTOPILOT = { mode: "unattended", started: "2026-12-03T08:00:00Z", ended: "2026-12-03T08:16:40Z", end_reason: null, stops: [], repairs: 0, resumes: 0, decides: 0, approves: 0 };
const OLD_TASK = {
  v: 1, kind: "task", at: "2026-12-03T10:00:00Z", task: "old-1", class: "T1", depth: "full", route: ["analyze", "implement", "verify", "consolidate"], status: "consolidated", created: "2026-12-01",
  autopilot: OLD_AUTOPILOT, stages: [], seconds: { total: 1000, waiting_person: 250, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: 1,
  findings: { by_severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 0, dismissed: 0 } }, gate: null,
  change: { commits: 2, files: 3, added: 10, deleted: 4 }, pr_url: "https://example.test/pr/1", tokens: [sonnet({ messages: 3, input: 5e5, output: 1e5 })], missing: { gate: "not a T3 or T4 task with a design" },
};

const tab = (...f: string[]): string => `${f.join("\t")}\n`;

const base = repoOnce("metrics-report-store", (t) => {
  const dir = tmpDir(t);
  git(dir, "init", "-q", "-b", "main", ".");
  writeFile(dir, ".ai/config.yaml", "forge: none\n");
  writeFile(dir, ".gitignore", ".ai/workspace/\n.ai/runtime/\n");
  commitAll(dir, "init");
  return dir;
});

/** A task's workspace, as a task filed and started leaves it. */
function addTask(dir: string, id: string, cls: string): void {
  writeFile(dir, `.ai/workspace/tasks/${id}/state`, `task_id: ${id}\n${cls === "" ? "" : `class: ${cls}\n`}status: active\ncreated_at: 2026-11-27\nupdated_at: 2026-11-27\n`);
  writeFile(dir, `.ai/workspace/tasks/${id}/task.md`, `# ${id}\n`);
}

/** T-1: T2, an autopilot run and a ledger; T-2: filed; old-1 and two stage lines in the extract journal. */
function scene(t: TestCtx): string {
  const dir = base(t);
  addTask(dir, "T-1", "T2");
  addTask(dir, "T-2", "");
  writeFile(
    dir,
    ".ai/workspace/tasks/T-1/autopilot",
    [
      tab(iso(0), "start", "attended"), tab(iso(60), "stage", "implement"), tab(iso(180), "stage", "review"), tab(iso(240), "stop", "need a person"),
      tab(iso(540), "answer", "go on"), tab(iso(600), "resume", "go on"), tab(iso(660), "stage", "review"), tab(iso(720), "end", "done"),
    ].join(""),
  );
  writeFile(
    dir,
    ".ai/workspace/tasks/T-1/findings",
    [tab("F1", "P1", "fixed", "src/a.ts:3", "one", "2026-11-27", ""), tab("F2", "P2", "open", "-", "two", "2026-11-27", ""), tab("F3", "P2", "dismissed", "x", "three", "2026-11-27", "why"), tab("F4", "P3", "closed", "x", "four", "2026-11-27", "")].join(""),
  );
  writeFile(dir, JOURNAL, [STAGE_IMPLEMENT, STAGE_REVIEW, OLD_TASK].map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

const stat = (n: number, mean: number, median: number, p90: number): Record<string, number | null> => ({ n, mean, median, p90 });
const NO_VERIFY = "no jig verify run was recorded for the task";

/** What `jig metrics --json` puts in `data`, as JSON. */
async function metrics(dir: string): Promise<{ unplaced_lines: number; tasks: Array<Record<string, any>>; summary: { by_class: Record<string, Record<string, unknown>>; by_week: Record<string, Record<string, unknown>> } }> {
  return JSON.parse(toJson(await metricsData(coreCtx(dir), {}))) as never;
}

/** What `jig metrics` prints. */
const textOf = async (dir: string): Promise<string> => metricsText(await metricsData(coreCtx(dir), {}));

/** The scene, and what the clone's journal holds of T-1's ships: CI red the first time, merged the second; and the review stretch split at the first. */
function shipped(t: TestCtx): string {
  const dir = scene(t);
  const ship = (n: number, from: number, at: number, o: Record<string, unknown>): Record<string, unknown> => ({ v: 1, kind: "ship", at: iso(at), task: "T-1", n, from: iso(from), level: "merge", draft: false, pr_url: null, head: null, code: null, cause: null, cause_code: null, ...o });
  const lines = [
    ship(1, 200, 210, { outcome: "not-merged", code: "ci-red" }),
    // The second ship began inside the review stretch (its end at the commit closed it), so the work before it is captured.
    ship(2, 230, 310, { outcome: "merged", cause: "ci", cause_code: "ci-red" }),
    // The same window again, later: the capture now says how much of it was after the pull request.
    { ...STAGE_REVIEW, at: iso(250), tokens_after_pr: [haiku({ input: 5e5, output: 5e5 })], tokens_after_pr_source: "claude-code: 1 transcript", after_pr_from: iso(200) },
  ];
  fs.appendFileSync(path.join(dir, JOURNAL), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return dir;
}

test("the reviews the forge holds reach the task, the summaries of its group and the text; a task without a reading is in no statistic", async (t) => {
  const dir = scene(t);
  const review = { forge: "github", reviews: 3, by_kind: { human: 2, bot: 1 }, reviewers: [], comments: 5, changes_requested: 1, approvals: 1, rounds: 2, first_review_seconds: 600 };
  // A closed line with a reading, and one whose reading was null: neither is the old-1 of a line written before the field.
  const line = (task: string, external_review: unknown): string => JSON.stringify({ ...OLD_TASK, task, external_review, missing: { external_review: "the forge did not answer: HTTP 502" } });
  fs.appendFileSync(path.join(dir, JOURNAL), `${line("new-1", review)}\n${line("new-2", null)}\n`);
  const data = await metrics(dir);
  const task = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  assert.deepEqual(task("new-1")["external_review"], review);
  assert.equal((task("new-1")["missing"] as Record<string, string>)["external_review"], "the forge did not answer: HTTP 502", "what the line said is kept");
  assert.equal(task("new-2")["external_review"], null);
  const t1 = data.summary.by_class["T1"] as Record<string, unknown>;
  assert.equal(t1["tasks"], 3);
  assert.deepEqual([t1["external_reviews"], t1["external_review_rounds"], t1["external_review_comments"], t1["first_review_seconds"]], [stat(1, 3, 3, 3), stat(1, 2, 2, 2), stat(1, 5, 5, 5), stat(1, 600, 600, 600)]);
  assert.deepEqual((data.summary.by_week["2026-W49"] as Record<string, unknown>)["external_review_rounds"], stat(1, 2, 2, 2));
  const text = (await textOf(dir)).split("\n");
  assert.ok(text.some((l) => l.startsWith("new-1 (closed)  T1") && l.includes("  review rounds 1  external reviews 3 (2 rounds)  ci -  findings")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("new-2 (closed)  T1") && l.includes("  external reviews -  ")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("T1: 3 task(s)") && l.endsWith("external review rounds 2, verify runs -, verify time -")), text.join("\n"));
});

test("the CI and the pull request a line holds reach the task, its waiting for CI is not overwritten, and the summaries and the text count them", async (t) => {
  const dir = scene(t);
  const ci = { forge: "github", runs: 3, reruns: 1, red_runs: 1, red_jobs: 2, red_job_names: [{ name: "tests", failures: 2 }], run_seconds: 1800, runner_wait_seconds: 240, wall_seconds: 2100 };
  const pr = { forge: "github", opened: "2026-12-03T09:00:00Z", merged: "2026-12-03T09:30:00Z", seconds_to_open: 3600, seconds_to_merge: 5400 };
  const line = (task: string, extra: Record<string, unknown>): string => JSON.stringify({ ...OLD_TASK, task, ...extra });
  const seconds = { total: 1000, waiting_person: 250, waiting_ci: 600, waiting_ci_source: "claude-code transcripts" };
  fs.appendFileSync(path.join(dir, JOURNAL), `${line("ci-1", { ci, pull_request: pr, seconds, missing: {} })}\n${line("ci-2", { ci: null, pull_request: null, missing: { ci: "the forge did not answer: HTTP 502", pull_request: "the forge did not answer: HTTP 502" } })}\n`);
  const data = await metrics(dir);
  const task = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  assert.deepEqual(task("ci-1")["ci"], ci);
  assert.deepEqual(task("ci-1")["pull_request"], pr);
  assert.deepEqual(task("ci-1")["seconds"], seconds, "the stored waiting for CI and its source come through");
  assert.deepEqual(task("ci-1")["missing"], {
    "autopilot.runner": "the line was written before runs recorded their runner",
    context_start: "no start stretch was captured",
    external_review: "recorded before Jig read external reviews",
    stages_source: "the line was written before Jig kept where the stages came from",
    sessions: "no stage was captured",
    subagents: "no stage was captured",
    tool_calls: "no stage was captured",
    after_pr: "no jig task ship was recorded for the task",
    verify: NO_VERIFY,
    implement_model: "no implement stretch was captured",
    first_review_findings: "no ended review stretch was captured",
  });
  assert.equal(task("ci-2")["ci"], null);
  assert.equal((task("ci-2")["missing"] as Record<string, string>)["ci"], "the forge did not answer: HTTP 502", "a line that has the field keeps the reason it gave");
  assert.deepEqual((task("ci-2")["seconds"] as Record<string, unknown>)["waiting_ci_source"], "not recorded");
  const t1 = data.summary.by_class["T1"] as Record<string, unknown>;
  assert.deepEqual([t1["ci_runs"], t1["ci_reruns"], t1["ci_run_seconds"], t1["ci_runner_wait_seconds"], t1["seconds_to_merge"]], [stat(1, 3, 3, 3), stat(1, 1, 1, 1), stat(1, 1800, 1800, 1800), stat(1, 240, 240, 240), stat(1, 5400, 5400, 5400)]);
  const text = (await textOf(dir)).split("\n");
  assert.ok(text.some((l) => l.startsWith("ci-1 (closed)  T1") && l.includes("  ci 3 runs, 1 reruns, 1 red  findings")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("ci-2 (closed)  T1") && l.includes("  ci -  findings")), text.join("\n"));
});

test("a journal line that cannot be placed is counted and said; a store of a newer schema is refused, not guessed at", async (t) => {
  const dir = scene(t);
  fs.appendFileSync(path.join(dir, JOURNAL), 'not json\n{"v":2,"kind":"task","at":"2026-12-03T10:00:00Z","task":"future"}\n');
  const data = await metrics(dir);
  assert.equal(data.unplaced_lines, 2);
  assert.deepEqual(data.tasks.map((x) => x.task), ["T-1", "T-2", "old-1"]);
  assert.match(await textOf(dir), /\n2 line\(s\) of \.ai\/runtime\/extract\.jsonl could not be placed in \.ai\/runtime\/jig\.db; they are kept as events of kind unplaced\n$/);
  // A newer Jig migrated the store: this one reads none of it.
  withStore({ root: dir, clock: fixedClock(0) }, (db) => db.exec("PRAGMA user_version = 2"));
  await assert.rejects(metricsData(coreCtx(dir), {}), (e: unknown) => e instanceof JigError && e.code === "failed" && /\.ai\/runtime\/jig\.db has schema 2; this Jig reads up to 1: update Jig/.test(e.message));
});

test("the data of a report: a task with ships shows them and the cost after the pull request; one without says why it has none; by_class sums them", async (t) => {
  const dir = shipped(t);
  const data = await metrics(dir);
  const t1 = data.tasks.find((x) => x["task"] === "T-1") as Record<string, any>;
  assert.equal(t1["ships"].count, 2);
  assert.equal(t1["ships"].repeated, 1);
  assert.deepEqual(t1["ships"].by_cause, { ci: 1, conflict: 0, refused: 0, unknown: 0 });
  assert.deepEqual(
    t1["ships"].items.map((i: Record<string, unknown>) => [i["n"], i["from"], i["at"], i["outcome"], i["code"], i["cause"], i["cause_code"]]),
    [[1, iso(200), iso(210), "not-merged", "ci-red", null, null], [2, iso(230), iso(310), "merged", null, "ci", "ci-red"]],
  );
  assert.deepEqual(t1["after_pr"], {
    from: iso(200), merged: iso(310), seconds_before: 200, seconds: 110, tokens: [haiku({ input: 5e5, output: 5e5 })], tokens_total: 1e6, cost_usd: 3, cost_before_usd: 7.6, cost_share: 0.283019,
  });
  assert.equal(t1["missing"]["after_pr"], undefined);
  // The ship's keys come right after the cost note.
  const keys = Object.keys(t1);
  assert.deepEqual(keys.slice(keys.indexOf("cost_note"), keys.indexOf("cost_note") + 4), ["cost_note", "ships", "after_pr", "missing"]);

  const t2 = data.tasks.find((x) => x["task"] === "T-2") as Record<string, any>;
  assert.deepEqual(t2["ships"], { count: 0, repeated: 0, by_cause: { ci: 0, conflict: 0, refused: 0, unknown: 0 }, items: [] });
  assert.equal(t2["after_pr"], null);
  assert.equal(t2["missing"]["after_pr"], "no jig task ship was recorded for the task");

  const none = { n: 0, mean: null, median: null, p90: null };
  assert.deepEqual(data.summary.by_class["T2"]?.["after_pr_cost_usd"], stat(1, 3, 3, 3));
  assert.equal(data.summary.by_class["T2"]?.["after_pr_share"], 0.283019);
  assert.deepEqual(data.summary.by_class["T2"]?.["ships_repeated"], stat(1, 1, 1, 1));
  assert.deepEqual(data.summary.by_class["T2"]?.["ships_by_cause"], { ci: 1, conflict: 0, refused: 0, unknown: 0 });
  assert.deepEqual(data.summary.by_class["T1"]?.["after_pr_cost_usd"], none);
  assert.equal(data.summary.by_class["T1"]?.["after_pr_share"], null);
  assert.deepEqual(data.summary.by_class["T1"]?.["ships_repeated"], none);
  assert.deepEqual(data.summary.by_class["T1"]?.["ships_by_cause"], { ci: 0, conflict: 0, refused: 0, unknown: 0 });
});

test("the text report names the cost after the pull request and the repeated ships on a task, and its share on a class", async (t) => {
  const dir = shipped(t);
  const text = await textOf(dir);
  const lines = text.split("\n");
  assert.ok((lines.find((l) => l.startsWith("T-1  ")) ?? "").includes("$10.60  after PR $3.00 (28%)  reships 1  review rounds 2"), text);
  assert.ok(!(lines.find((l) => l.startsWith("T-2  ")) ?? "").includes("after PR"), text);
  assert.ok(!(lines.find((l) => l.startsWith("T-2  ")) ?? "").includes("reships"), text);
  assert.ok(lines.includes("T2: 1 task(s), median time 12m, tokens 5.6M, $10.60, waiting share 42%, after PR share 28%, external review rounds -, verify runs -, verify time -"), text);
  assert.ok(lines.includes("T1: 1 task(s), median time 17m, tokens 600k, $2.00, waiting share 25%, after PR share -, external review rounds -, verify runs -, verify time -"), text);
});
