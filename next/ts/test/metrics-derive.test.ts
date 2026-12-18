// What one task leaves behind: the rows housekeeping writes when it moves a closed task's workspace to the trash (core/metrics/derive.ts,
// the hook in core/housekeeping), the trim of the metrics store by housekeeping.extract_ttl, and the cases in which a number is not known.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { lastRun, runFacts, segments } from "../src/core/metrics/autopilot-journal.ts";
import { sumStageTokens } from "../src/core/metrics/derive.ts";
import { PICKUP_SOURCE_PREFIX } from "../src/core/metrics/transcripts.ts";
import { setConfig } from "./config-helpers.ts";
import { Clock, commitFile } from "./hk-run-helpers.ts";
import { fixtureTask, installed, PATH_NO_JIG } from "./status-head-helpers.ts";
import { git, jig, writeFile } from "./task-helpers.ts";
import { iso, storeLines } from "./metrics-helpers.ts";

const tab = (...f: string[]): string => `${f.join("\t")}\n`;
const JOURNAL = ".ai/runtime/extract.jsonl";
const SONNET = { model: "claude-sonnet-5-5", speed: "standard", messages: 1, input: 1000, output: 100, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };

/** A project whose consolidated T3 task `landed` is merged, so the next housekeeping run purges it; its workspace is rich. */
async function landed(t: TestContext): Promise<string> {
  const dir = await installed(t);
  setConfig(dir, "forge", "none");
  setConfig(dir, "housekeeping.fetch", "false");
  git(dir, "checkout", "-q", "-b", "ff-merged");
  commitFile(new Clock(), dir, "ff.txt", "ff\n", "ff work");
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "-q", "--ff-only", "ff-merged");
  fixtureTask(dir, "landed", "ff-merged", "consolidated", "class:T3", "knowledge_consolidated:true");
  const ws = ".ai/workspace/tasks/landed";
  writeFile(dir, `${ws}/design.md`, "# design\n\n## Gate questions\n\n### One?\n\nx\n\n### Two?\n\ny\n");
  writeFile(dir, `${ws}/autopilot`, [tab(iso(0), "start", "unattended"), tab(iso(100), "stage", "review"), tab(iso(160), "end", "")].join(""));
  writeFile(dir, `${ws}/findings`, [tab("F1", "P1", "fixed", "a.ts:1", "first", "2026-11-27", ""), tab("F2", "P3", "open", "-", "second", "2026-11-27", "")].join(""));
  writeFile(dir, JOURNAL, `${JSON.stringify({ v: 1, kind: "stage", at: iso(160), task: "landed", stage: "review", from: iso(100), to: iso(160), seconds: 60, tokens: [SONNET], tokens_source: "claude-code: 1 transcript" })}\n`);
  return dir;
}

test("housekeeping writes the task and its findings to the metrics store before the workspace goes to the trash", async (t) => {
  const dir = await landed(t);
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(!fs.existsSync(path.join(dir, ".ai", "workspace", "tasks", "landed", "state")), "the workspace was moved");
  const lines = storeLines(dir);
  const task = lines.find((l) => l.kind === "task");
  assert.deepEqual(
    { ...task, at: undefined },
    {
      v: 1, kind: "task", at: undefined, task: "landed", class: "T3", depth: "full",
      route: ["discover", "design", "human gate", "implement", "architecture review", "verify", "consolidate"], status: "consolidated", created: "2026-11-26",
      autopilot: { mode: "unattended", started: iso(0), ended: iso(160), end_reason: null, stops: [], repairs: 0, resumes: 0, decides: 0, approves: 0, runner: null, pickups: 0 },
      stages_source: "autopilot journal",
      stages: [{ stage: "start", from: iso(0), to: iso(100), seconds: 100 }, { stage: "review", from: iso(100), to: iso(160), seconds: 60 }],
      seconds: { total: 160, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: 1,
      // The fixture has no pull request, so there is nothing to read the reviews or the CI of.
      external_review: null, ci: null, pull_request: null,
      findings: { by_severity: { P0: 0, P1: 1, P2: 0, P3: 1 }, by_status: { open: 1, fixed: 1, closed: 0, dismissed: 0 } },
      // A T3 design nobody approved yet waits at its gate; the two `###` questions are counted.
      gate: { state: "waiting", by: null, questions: 2 },
      // The fixture has no fork point, so there is no size to read, and the line says why.
      change: null, pr_url: null, tokens: [SONNET],
      missing: {
        "autopilot.end_reason": "the end of the run gave no reason",
        "autopilot.runner": "the run's start named no runner (not a run of a set)",
        "gate.by": "nobody has decided at the gate",
        change: "the task has no branch and fork point",
        pr_url: "no pull request is recorded for the task",
        external_review: "no pull request is recorded for the task",
        ci: "no pull request is recorded for the task",
        pull_request: "no pull request is recorded for the task",
      },
    },
  );
  assert.match(String(task?.["at"]), /^2026-11-27T14:03:00Z$/);
  const findings = lines.filter((l) => l.kind === "finding");
  assert.deepEqual(
    findings.map((l) => ({ ...l, at: undefined })),
    [
      { v: 1, kind: "finding", at: undefined, task: "landed", finding: "F1", severity: "P1", status: "fixed", where: "a.ts:1", summary: "first", date: "2026-11-27", reason: null, finder: null, finder_source: "recorded before Jig kept who found a finding", round: null, round_source: "recorded before Jig kept the review round" },
      { v: 1, kind: "finding", at: undefined, task: "landed", finding: "F2", severity: "P3", status: "open", where: null, summary: "second", date: "2026-11-27", reason: null, finder: null, finder_source: "recorded before Jig kept who found a finding", round: null, round_source: "recorded before Jig kept the review round" },
    ],
  );
  // The closed task is now read from its line: it is not live, and was closed the day the line was written.
  const out = JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } };
  assert.deepEqual([out.data.tasks[0]?.["live"], out.data.tasks[0]?.["closed"], out.data.tasks[0]?.["week"]], [false, "2026-11-27", "2026-W48"]);
});

test("a dry housekeeping run records nothing, and the run's own trim keeps the fresh rows and drops the old ones", async (t) => {
  const dir = await landed(t);
  const journal = path.join(dir, JOURNAL);
  const old = `${JSON.stringify({ v: 1, kind: "stage", at: "2026-01-01T00:00:00Z", task: "ancient", stage: "x", from: "a", to: "b", seconds: 1, tokens: null, tokens_source: "n" })}\n`;
  fs.appendFileSync(journal, old);
  const before = fs.readFileSync(journal, "utf8");
  await jig(dir, ["housekeeping", "--dry-run"], { env: { PATH: PATH_NO_JIG } });
  assert.equal(fs.readFileSync(journal, "utf8"), before, "a dry run does not touch the journal");
  assert.ok(!storeLines(dir).some((l) => l.kind === "task"), "a dry run does not record");
  // Pinned now is 2026-11-27: the line of 2026-01-01 is 330 days old, and the default keeps 180.
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  const tasks = storeLines(dir).map((l) => l["task"]);
  assert.ok(!tasks.includes("ancient"), "the old line is gone");
  assert.ok(tasks.includes("landed"));
});

test("housekeeping.extract_ttl is the age a line is kept for", async (t) => {
  const dir = await landed(t);
  setConfig(dir, "housekeeping.extract_ttl", "400d");
  fs.appendFileSync(path.join(dir, JOURNAL), `${JSON.stringify({ v: 1, kind: "stage", at: "2026-01-01T00:00:00Z", task: "ancient", stage: "x", from: "a", to: "b", seconds: 1, tokens: null, tokens_source: "n" })}\n`);
  await jig(dir, ["housekeeping"], { env: { PATH: PATH_NO_JIG } });
  assert.ok(storeLines(dir).some((l) => l["task"] === "ancient"));
});

test("a live task whose run has not ended has no total, and one whose branch is gone takes its size from what the end of the run kept", async (t) => {
  const dir = await landed(t);
  const ws = ".ai/workspace/tasks/landed";
  writeFile(dir, `${ws}/autopilot`, [tab(iso(0), "start", "attended"), tab(iso(100), "stage", "verify")].join(""));
  const get = async (): Promise<Record<string, unknown>> =>
    ((JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0]) as Record<string, unknown>;
  const open = await get();
  assert.deepEqual(open["seconds"], { total: null, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" });
  assert.equal((open["missing"] as Record<string, string>)["seconds.total"], "the run has not ended");
  assert.equal(open["review_rounds"], 0);

  // With a fork point recorded and the branch deleted, the size is gone with it.
  const base = git(dir, "rev-parse", "main~1").trim();
  fs.appendFileSync(path.join(dir, ws, "state"), `base_commit: ${base}\n`);
  assert.deepEqual((await get())["change"], { commits: 1, files: 1, added: 1, deleted: 0 });
  git(dir, "branch", "-q", "-D", "ff-merged");
  const gone = await get();
  assert.equal(gone["change"], null);
  assert.equal((gone["missing"] as Record<string, string>)["change"], "the branch is gone and no change size was kept at the end of the run");
  writeFile(dir, `${ws}/change`, "3 4 50 6\n");
  assert.deepEqual((await get())["change"], { commits: 3, files: 4, added: 50, deleted: 6 });
});

test("a task's external review is read from the file housekeeping kept: not there yet, a value, or why the forge gave none", async (t) => {
  const dir = await landed(t);
  const ws = ".ai/workspace/tasks/landed";
  fs.appendFileSync(path.join(dir, ws, "state"), "pr_url: https://github.com/example/example/pull/7\n");
  const get = async (): Promise<Record<string, unknown>> =>
    ((JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0]) as Record<string, unknown>;
  const why = async (): Promise<unknown> => ((await get())["missing"] as Record<string, string>)["external_review"];

  const none = await get();
  assert.equal(none["external_review"], null);
  assert.equal(await why(), "read from the forge when housekeeping files the closed task");

  const value = { forge: "github", reviews: 0, by_kind: { human: 0, bot: 0 }, reviewers: [], comments: 0, changes_requested: 0, approvals: 0, rounds: 0, first_review_seconds: null };
  writeFile(dir, `${ws}/external-review`, `${JSON.stringify(value)}\n`);
  const read = await get();
  assert.deepEqual(read["external_review"], value);
  assert.equal(await why(), undefined);
  assert.equal((read["missing"] as Record<string, string>)["external_review.first_review_seconds"], "nobody but the author reviewed the pull request");

  writeFile(dir, `${ws}/external-review`, `${JSON.stringify({ unavailable: "the forge did not answer: HTTP 502" })}\n`);
  assert.equal((await get())["external_review"], null);
  assert.equal(await why(), "the forge did not answer: HTTP 502");

  writeFile(dir, `${ws}/external-review`, "{ not json");
  assert.equal(await why(), "read from the forge when housekeeping files the closed task", "a file that cannot be read is no file");
});

test("a task's CI and pull request times are read from the ci-runs file, counted from the first start; the wait for CI is not taken from it", async (t) => {
  const dir = await landed(t);
  const ws = ".ai/workspace/tasks/landed";
  fs.appendFileSync(path.join(dir, ws, "state"), "pr_url: https://github.com/example/example/pull/7\n");
  // Two runs: the pull request was opened in the first, and the last run is [1000, 1600].
  writeFile(dir, `${ws}/autopilot`, [tab(iso(0), "start", "attended"), tab(iso(600), "end", "stopped"), tab(iso(1000), "start", "attended"), tab(iso(1600), "end", "done")].join(""));
  const get = async (): Promise<Record<string, unknown>> =>
    ((JSON.parse((await jig(dir, ["metrics", "--json", "--task", "landed"], { env: { PATH: PATH_NO_JIG } })).out) as { data: { tasks: Array<Record<string, unknown>> } }).data.tasks[0]) as Record<string, unknown>;
  const missing = (task: Record<string, unknown>): Record<string, string> => task["missing"] as Record<string, string>;
  const READ = "read from the forge when housekeeping files the closed task";

  const none = await get();
  assert.deepEqual([none["ci"], none["pull_request"], missing(none)["ci"], missing(none)["pull_request"]], [null, null, READ, READ]);

  const ci = { forge: "github", runs: 2, reruns: 0, red_runs: 0, red_jobs: 0, red_job_names: [], run_seconds: 500, runner_wait_seconds: 10, wall_seconds: 600 };
  const pull = { forge: "github", opened: iso(500), merged: null };
  // CI ran [900, 1200] and [1500, 2000], inside the last run in part: seconds.waiting_ci is the transcripts' measure, not this one.
  writeFile(dir, `${ws}/ci-runs`, `${JSON.stringify({ pull_request: pull, ci, windows: [[iso(900), iso(1200)], [iso(1500), iso(2000)]] })}\n`);
  const got = await get();
  assert.deepEqual(got["ci"], ci);
  assert.deepEqual(got["pull_request"], { ...pull, seconds_to_open: 500, seconds_to_merge: null });
  assert.deepEqual(got["seconds"], { total: 600, waiting_person: 0, waiting_ci: null, waiting_ci_source: "not recorded" });
  assert.equal(missing(got)["ci"], undefined);
  assert.equal(missing(got)["pull_request"], undefined);
  assert.equal(missing(got)["pull_request.merged"], "the pull request was not merged");
  assert.equal(missing(got)["pull_request.seconds_to_merge"], "the pull request was not merged");
  assert.equal(missing(got)["pull_request.seconds_to_open"], undefined);

  // Merged at 4000: counted from the first start too. Opened before it: no number, and the reason.
  writeFile(dir, `${ws}/ci-runs`, `${JSON.stringify({ pull_request: { ...pull, opened: iso(-50), merged: iso(4000) }, ci, windows: [] })}\n`);
  const merged = await get();
  assert.deepEqual(merged["pull_request"], { forge: "github", opened: iso(-50), merged: iso(4000), seconds_to_open: null, seconds_to_merge: 4000 });
  assert.equal(missing(merged)["pull_request.seconds_to_open"], "the pull request was opened before the task's first autopilot run started");

  // The forge gave the pull request but not the CI: the times stay.
  writeFile(dir, `${ws}/ci-runs`, `${JSON.stringify({ pull_request: pull, ci: { unavailable: "the pull request has more CI runs than Jig reads (30)" }, windows: [] })}\n`);
  const noCi = await get();
  assert.equal(noCi["ci"], null);
  assert.equal(missing(noCi)["ci"], "the pull request has more CI runs than Jig reads (30)");
  assert.equal(missing(noCi)["pull_request"], undefined);
  assert.equal((noCi["pull_request"] as Record<string, unknown>)["seconds_to_open"], 500);

  // The whole reading refused, and a task that never ran.
  writeFile(dir, `${ws}/ci-runs`, `${JSON.stringify({ unavailable: "the forge did not answer: HTTP 502" })}\n`);
  const refused = await get();
  assert.deepEqual([refused["ci"], refused["pull_request"], missing(refused)["pull_request"]], [null, null, "the forge did not answer: HTTP 502"]);
  writeFile(dir, `${ws}/ci-runs`, `${JSON.stringify({ pull_request: pull, ci, windows: [] })}\n`);
  fs.rmSync(path.join(dir, ws, "autopilot"));
  const never = await get();
  assert.equal(missing(never)["pull_request.seconds_to_open"], "the task has no autopilot run to count from");
});

test("runFacts reads the runner and the pickups of the last run; the stretches of the run do not see either line", () => {
  const journal = (...rows: string[][]): string => rows.map((r) => tab(...r)).join("");
  const plain = [["start", "attended"], ["stage", "implement"], ["stage", "verify"], ["end", "done"]];
  const at = (rows: string[][], extra: Record<number, string[][]>): string[][] => rows.flatMap((r, i) => [[iso(i * 60), ...r], ...(extra[i] ?? []).map((e) => [iso(i * 60), ...e])]);
  const withLines = journal(...at(plain, { 0: [["runner", "session"]], 1: [["pickup", "ship was left"]], 2: [["pickup", "close it"], ["runner", "subagent"]] }));
  const without = journal(...at(plain, {}));
  const facts = runFacts(lastRun(withLines));
  assert.deepEqual([facts?.runner, facts?.pickups], ["subagent", 2], "the last runner line of the run wins");
  assert.deepEqual([runFacts(lastRun(without))?.runner, runFacts(lastRun(without))?.pickups], [null, 0]);
  const strange = journal(...at(plain, { 0: [["runner", "Session"]] }));
  assert.equal(runFacts(lastRun(strange))?.runner, null, "a word that is not a runner names none");
  // The same stretches with and without the lines: they are no points of the run.
  const stretches = (j: string): unknown[] => segments(lastRun(j)).map(({ stage, from, to, seconds }) => ({ stage, from, to, seconds }));
  assert.deepEqual(stretches(withLines), stretches(without));
  assert.deepEqual(segments(lastRun(withLines)).map((s) => [s.stage, s.seconds]), [["start", 60], ["implement", 60], ["verify", 60]]);
  // A new start is a new run: the earlier run's runner and pickups are not carried over.
  const again = journal(...at(plain, { 0: [["runner", "session"]], 1: [["pickup", "x"]] }), [iso(900), "start", "attended"], [iso(960), "end", ""]);
  assert.deepEqual([runFacts(lastRun(again))?.runner, runFacts(lastRun(again))?.pickups], [null, 0]);
});

test("the tokens of a task skip a stretch the coordinator closed after a pickup, and are null only when every stretch was one or one is not known", () => {
  const ok = { v: 1, kind: "stage", at: iso(0), task: "T", stage: "implement", tokens: [SONNET], tokens_source: "claude-code: 1 transcript" };
  const picked = { v: 1, kind: "stage", at: iso(0), task: "T", stage: "start", tokens: null, tokens_source: `${PICKUP_SOURCE_PREFIX}, whose tokens are not the task's` };
  const unknown = { v: 1, kind: "stage", at: iso(0), task: "T", stage: "verify", tokens: null, tokens_source: "unavailable: no Claude Code session id" };
  assert.deepEqual(sumStageTokens([ok, picked]), { tokens: [SONNET], why: null });
  assert.deepEqual(sumStageTokens([picked, ok, ok]).tokens?.[0]?.messages, 2);
  assert.deepEqual(sumStageTokens([picked]), { tokens: null, why: picked.tokens_source });
  assert.deepEqual(sumStageTokens([ok, picked, unknown]), { tokens: null, why: "unavailable: no Claude Code session id" });
  assert.deepEqual(sumStageTokens([]), { tokens: null, why: "no stage was captured" });
});
