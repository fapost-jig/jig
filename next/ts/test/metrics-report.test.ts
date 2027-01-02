// `jig metrics [--task <id>] [--since <day>] [--json]` (cli/metrics.ts, core/metrics/report.ts): the whole shape of the answer for a
// live task with an autopilot run, a live task with nothing, and a closed task that only the journal remembers; the summaries,
// the filters, the refusals, and that reading writes only the store. The journal and the workspaces are written by hand, so every number
// of the expectation is one a person can check against them.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { isoWeek, summarise } from "../src/core/metrics/report.ts";
import { tmpDir } from "./helpers.ts";
import { git, jig, ok, stateValue, started, taskDir, taskProject, writeFile } from "./task-helpers.ts";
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

/** T-1: started, T2, an autopilot run and a ledger written by hand; T-2: filed; old-1 and two stage lines in the extract journal. */
async function scene(t: TestContext): Promise<string> {
  const dir = taskProject(t);
  await started(dir, "T-1");
  await ok(dir, ["task", "set", "T-1", "class", "T2"]);
  await ok(dir, ["task", "new", "T-2"]);
  const tab = (...f: string[]): string => `${f.join("\t")}\n`;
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
const NO_VERIFY = "no jig verify run was recorded for the task"; const NO_GIVEN = "no jig context resolve of a stage was recorded for the task";
const NO_EDITS = "no stretch of it recorded edits";
const none = { n: 0, mean: null, median: null, p90: null };
/** The statistics of the external reviews and of the verify runs of a group none of whose tasks had a reading or a run. */
const NO_READINGS = { external_reviews: none, external_review_rounds: none, external_review_comments: none, first_review_seconds: none, verify_runs: none, verify_red: none, verify_seconds: none };
const noShips = { count: 0, repeated: 0, by_cause: { ci: 0, conflict: 0, refused: 0, unknown: 0 }, items: [] };
const noCauses = { ci: 0, conflict: 0, refused: 0, unknown: 0 };
const NO_SHIP = "no jig task ship was recorded for the task";
const shipless = { after_pr_cost_usd: none, after_pr_share: null, ships_repeated: none, ships_by_cause: noCauses };
/** The five statistics of the CI and the merge time of a group none of whose tasks had a reading. */
const NO_CI = { ci_runs: none, ci_reruns: none, ci_run_seconds: none, ci_runner_wait_seconds: none, seconds_to_merge: none };
const NO_PR = "no pull request is recorded for the task";
const BEFORE_CI = "recorded before Jig read CI runs";

test("jig metrics --json: the whole answer for a live task with a run, a live task with nothing and a closed task", async (t) => {
  const dir = await scene(t);
  const created = stateValue(dir, "T-1", "created_at") as string;
  const week = isoWeek(created);
  const r = await jig(dir, ["metrics", "--json"]);
  assert.equal(r.code, 0, r.err);
  const envelope = JSON.parse(r.out) as { schema: number; revision: number; generated_at: string; data: unknown };
  assert.deepEqual([envelope.schema, typeof envelope.revision, envelope.generated_at], [1, "number", iso(180)]);
  const noFinder = { review: 0, verify: 0, ci: 0, "pull-request": 0, "after-merge": 0 };
  const zeros = { by_severity: { P0: 0, P1: 0, P2: 0, P3: 0 }, by_status: { open: 0, fixed: 0, closed: 0, dismissed: 0 }, by_finder: { ...noFinder, unknown: 0 }, items: [] };
  // The hand-written ledger has lines of seven fields: nobody is known to have found them, in no round.
  const old = { finder: null, round: null, missing: { finder: "recorded before Jig kept who found a finding", round: "recorded before Jig kept the review round" } };
  const t1Findings = {
    by_severity: { P0: 0, P1: 1, P2: 2, P3: 1 }, by_status: { open: 1, fixed: 1, closed: 1, dismissed: 1 }, by_finder: { ...noFinder, unknown: 4 },
    items: [
      { finding: "F1", severity: "P1", status: "fixed", ...old }, { finding: "F2", severity: "P2", status: "open", ...old },
      { finding: "F3", severity: "P2", status: "dismissed", ...old }, { finding: "F4", severity: "P3", status: "closed", ...old },
    ],
  };
  const t1Tokens = [haiku({ input: 1e6, output: 1e6 }), sonnet({ messages: 2, input: 1e6, output: 1e5, cache_read: 2e6, cache_write_5m: 4e5, cache_write_1h: 1e5 })];
  // Rows written before Jig kept the activity of a stretch have none of it.
  const noActivity = { agents: null, source: null, session: null, subagents: null, tool_calls: null, tool_errors: null, edits: null, agent_seconds: null, person_seconds: null, ci_seconds: null, split_source: null, effort: null, effort_source: null };
  const stagesOut = (l: typeof STAGE_IMPLEMENT): unknown => ({ stage: l.stage, from: l.from, to: l.to, seconds: l.seconds, tokens: l.tokens, tokens_source: l.tokens_source, ...noActivity });
  const expected = {
    journal: ".ai/runtime/jig.db",
    journal_version: 1,
    project_id: git(dir, "rev-list", "--max-parents=0", "HEAD").trim(),
    unplaced_lines: 0,
    prices_as_of: "2027-01-02",
    cost_basis: "anthropic-api-list-price",
    project: path.basename(dir),
    tasks: [
      {
        task: "T-1", live: true, class: "T2", depth: "full", route: ["analyze", "plan", "implement", "review", "verify", "consolidate"], status: "active", created, closed: null, week,
        autopilot: { mode: "attended", started: iso(0), ended: iso(720), end_reason: "done", stops: [{ at: iso(240), reason: "need a person" }], repairs: 0, resumes: 1, decides: 0, approves: 0, runner: null, pickups: 0 },
        stages_source: "autopilot journal",
        stages: [
          { stage: "start", from: iso(0), to: iso(60), seconds: 60 },
          { stage: "implement", from: iso(60), to: iso(180), seconds: 120 },
          { stage: "review", from: iso(180), to: iso(240), seconds: 60 },
          { stage: "review", from: iso(600), to: iso(660), seconds: 60 },
          { stage: "review", from: iso(660), to: iso(720), seconds: 60 },
        ],
        seconds: { total: 720, waiting_person: 300, waiting_ci: null, waiting_ci_source: "not recorded" },
        review_rounds: 2,
        external_review: null,
        ci: null,
        pull_request: null,
        findings: t1Findings,
        implement_model: null,
        first_review_findings: null,
        gate: null,
        change: { commits: 0, files: 0, added: 0, deleted: 0 },
        pr_url: null,
        tokens: t1Tokens,
        tokens_total: 5600000,
        context_start: null,
        stages_tokens: [stagesOut(STAGE_IMPLEMENT), stagesOut(STAGE_REVIEW)],
        sessions: null, subagents: null, tool_calls: null, refusals: {}, verify: null, context_given: null, start_reread: null,
        cost_usd: 10.6,
        cost_note: null,
        ships: noShips,
        after_pr: null,
        missing: {
          after_pr: NO_SHIP, gate: "not a T3 or T4 task with a design", pr_url: NO_PR, external_review: NO_PR, ci: NO_PR, pull_request: NO_PR,
          "autopilot.runner": "the run's start named no runner (not a run of a set)", context_start: "no start stretch was captured", verify: NO_VERIFY,
          sessions: "not recorded", subagents: "not recorded", tool_calls: "not recorded",
          implement_model: "an implement stretch was captured before Jig counted edits", first_review_findings: "a finding's finder or review round is not known", context_given: NO_GIVEN, start_reread: "not recorded",
        },
      },
      {
        task: "T-2", live: true, class: null, depth: "full", route: null, status: "active", created, closed: null, week,
        autopilot: null, stages_source: null, stages: [], seconds: { total: null, waiting_person: null, waiting_ci: null, waiting_ci_source: "no stage was captured" }, review_rounds: null, external_review: null, ci: null, pull_request: null,
        findings: zeros, implement_model: null, first_review_findings: null, gate: null, change: null, pr_url: null, tokens: null, tokens_total: null, context_start: null, stages_tokens: [], sessions: null, subagents: null, tool_calls: null, refusals: {}, verify: null, cost_usd: null, cost_note: null, ships: noShips, after_pr: null, context_given: null, start_reread: null,
        missing: {
          verify: NO_VERIFY, context_given: NO_GIVEN, start_reread: "no stage was captured",
          after_pr: NO_SHIP, stages_source: "the task has neither an autopilot run nor stage marks", sessions: "no stage was captured", subagents: "no stage was captured", tool_calls: "no stage was captured",
          class: "the task has no class", route: "the task has no class", autopilot: "the task has no autopilot run", "seconds.total": "the task has no autopilot run",
          "seconds.waiting_person": "the task has no autopilot run", review_rounds: "the task has no autopilot run", gate: "not a T3 or T4 task with a design",
          change: "the task has no branch and fork point", pr_url: NO_PR, external_review: NO_PR, ci: NO_PR, pull_request: NO_PR, tokens: "no stage was captured",
          context_start: "no start stretch was captured", implement_model: "no implement stretch was captured", first_review_findings: "the task's review rounds are not known",
        },
      },
      {
        task: "old-1", live: false, class: "T1", depth: "full", route: ["analyze", "implement", "verify", "consolidate"], status: "consolidated", created: "2026-12-01", closed: "2026-12-03", week: "2026-W49",
        // A line written before runs recorded their runner is shown with none and no pickups, and says why.
        autopilot: { ...OLD_AUTOPILOT, runner: null, pickups: 0 }, stages_source: null, stages: [], seconds: { total: 1000, waiting_person: 250, waiting_ci: null, waiting_ci_source: "not recorded" }, review_rounds: 1,
        // A line written before Jig read external reviews has no such field: null, and it says why.
        external_review: null,
        // Nor had it read CI runs: and its waiting for CI stays as it was written.
        ci: null, pull_request: null,
        findings: zeros, implement_model: null, first_review_findings: null, gate: null, change: { commits: 2, files: 3, added: 10, deleted: 4 }, pr_url: "https://example.test/pr/1",
        tokens: [sonnet({ messages: 3, input: 5e5, output: 1e5 })], tokens_total: 600000, context_start: null, stages_tokens: [], sessions: null, subagents: null, tool_calls: null, refusals: {}, verify: null, cost_usd: 2, cost_note: null, ships: noShips, after_pr: null, context_given: null, start_reread: null,
        missing: {
          after_pr: NO_SHIP, gate: "not a T3 or T4 task with a design", "autopilot.runner": "the line was written before runs recorded their runner", context_start: "no start stretch was captured",
          stages_source: "the line was written before Jig kept where the stages came from", sessions: "no stage was captured", subagents: "no stage was captured", tool_calls: "no stage was captured",
          external_review: "recorded before Jig read external reviews", ci: BEFORE_CI, pull_request: BEFORE_CI, verify: NO_VERIFY,
          implement_model: "no implement stretch was captured", first_review_findings: "no ended review stretch was captured", context_given: NO_GIVEN, start_reread: "no stage was captured",
        },
      },
    ],
    summary: {
      by_class: {
        T1: { tasks: 1, seconds: stat(1, 1000, 1000, 1000), tokens: stat(1, 600000, 600000, 600000), cost_usd: stat(1, 2, 2, 2), review_rounds: stat(1, 1, 1, 1), ...NO_READINGS, ...shipless, ...NO_CI, waiting_share: 0.25 },
        T2: { tasks: 1, seconds: stat(1, 720, 720, 720), tokens: stat(1, 5600000, 5600000, 5600000), cost_usd: stat(1, 10.6, 10.6, 10.6), review_rounds: stat(1, 2, 2, 2), ...NO_READINGS, ...shipless, ...NO_CI, waiting_share: 0.416667 },
        unclassified: { tasks: 1, seconds: none, tokens: none, cost_usd: none, review_rounds: none, ...NO_READINGS, ...shipless, ...NO_CI, waiting_share: null },
      },
      by_week: {
        [week as string]: { tasks: 2, seconds: stat(1, 720, 720, 720), tokens: stat(1, 5600000, 5600000, 5600000), cost_usd: stat(1, 10.6, 10.6, 10.6), review_rounds: stat(1, 2, 2, 2), ...NO_READINGS, ...NO_CI },
        "2026-W49": { tasks: 1, seconds: stat(1, 1000, 1000, 1000), tokens: stat(1, 600000, 600000, 600000), cost_usd: stat(1, 2, 2, 2), review_rounds: stat(1, 1, 1, 1), ...NO_READINGS, ...NO_CI },
      },
      // Both tasks with a run named no runner: a run that is not one of a set. T-2 has no run and is in no group.
      by_runner: {
        none: { tasks: 2, seconds: stat(2, 860, 720, 1000), tokens: stat(2, 3100000, 600000, 5600000), cost_usd: stat(2, 6.3, 2, 10.6), review_rounds: stat(2, 1.5, 1, 2), ...NO_READINGS, ...NO_CI, context_start: none, picked_up: 0, pickups: 0 },
      },
      by_model: {
        "claude-haiku-4-5": { tasks: 1, tokens: stat(1, 2e6, 2e6, 2e6), cost_usd: stat(1, 6, 6, 6) },
        // Two tasks used it: 3.6M and 0.6M tokens, $4.6 and $2.0; the median is the lower one, p90 the second of two.
        "claude-sonnet-5-5": { tasks: 2, tokens: stat(2, 2100000, 600000, 3600000), cost_usd: stat(2, 3.3, 2, 4.6) },
      },
      by_stage: {
        implement: { stages: 1, seconds: stat(1, 120, 120, 120), tokens: stat(1, 3600000, 3600000, 3600000), cost_usd: stat(1, 4.6, 4.6, 4.6), agent_seconds: none, person_seconds: none, ci_seconds: none },
        review: { stages: 1, seconds: stat(1, 60, 60, 60), tokens: stat(1, 2e6, 2e6, 2e6), cost_usd: stat(1, 6, 6, 6), agent_seconds: none, person_seconds: none, ci_seconds: none },
      },
      // The rows kept tokens and no edits.
      by_stage_model: {
        implement: { "claude-sonnet-5-5": { stages: 1, tokens: stat(1, 3600000, 3600000, 3600000), cost_usd: stat(1, 4.6, 4.6, 4.6), edit_calls: null, repeated_edits: null, repeated_edit_share: null, missing: { edit_calls: NO_EDITS, repeated_edits: NO_EDITS } } },
        review: { "claude-haiku-4-5": { stages: 1, tokens: stat(1, 2e6, 2e6, 2e6), cost_usd: stat(1, 6, 6, 6), edit_calls: null, repeated_edits: null, repeated_edit_share: null, missing: { edit_calls: NO_EDITS, repeated_edits: NO_EDITS } } },
      },
      by_implement_model: {}, by_context_stage: {}, by_agent_type: {},
    },
    // Nothing recorded the project's spend in this scene (spend is in test/metrics-spend.test.ts): every key is there, null.
    spend: {
      runtimes: ["claude-code"], source: (envelope.data as { spend: { source: string } }).spend.source, from: null, to: null, days: 0, captured_at: null, tokens: null, tokens_total: null, cost_usd: null, cost_note: null,
      tasks_cost_usd: null, stages_unknown: 0, unattributed_cost_usd: null, unattributed_share: null, models: {}, by_day: [],
      missing: { tokens: "no day was recorded: housekeeping records the project's spend once a day" },
    },
  };
  assert.deepEqual(envelope.data, expected);
});

test("runner, pickups and the context at start reach every task, and by_runner groups the tasks that have a run: subagent, session, none, in that order", async (t) => {
  const dir = taskProject(t);
  const tab = (...f: string[]): string => `${f.join("\t")}\n`;
  const run = (...rest: string[]): string => [tab(iso(0), "start", "attended"), ...rest, tab(iso(600), "end", "done")].join("");
  const ids = ["A-none", "B-session", "C-subagent", "D-weird", "E-idle"];
  for (const id of ids) await ok(dir, ["task", "new", id]);
  writeFile(dir, ".ai/workspace/tasks/A-none/autopilot", run());
  writeFile(dir, ".ai/workspace/tasks/B-session/autopilot", run(tab(iso(0), "runner", "session"), tab(iso(300), "pickup", "ship was left"), tab(iso(400), "pickup", "the merge was left")));
  writeFile(dir, ".ai/workspace/tasks/C-subagent/autopilot", run(tab(iso(0), "runner", "subagent")));
  // A runner line that is neither word is no runner.
  writeFile(dir, ".ai/workspace/tasks/D-weird/autopilot", run(tab(iso(0), "runner", "sessions")));
  const stage = (task: string, extra: Record<string, unknown>): Record<string, unknown> => ({ v: 1, kind: "stage", at: iso(60), task, stage: "start", from: iso(0), to: iso(60), seconds: 60, tokens: null, tokens_source: "x", ...extra });
  writeFile(
    dir,
    JOURNAL,
    [
      stage("B-session", { context_start: 100000, context_start_source: "claude-code" }),
      stage("C-subagent", { context_start: 40000, context_start_source: "claude-code" }),
      stage("A-none", { context_start: null, context_start_source: "unavailable: no Claude Code session id" }),
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
  );
  const r = await jig(dir, ["metrics", "--json"]);
  assert.equal(r.code, 0, r.err);
  const data = (JSON.parse(r.out) as { data: { tasks: Array<Record<string, unknown>>; summary: { by_runner: Record<string, Record<string, unknown>> } } }).data;
  const task = (id: string): Record<string, unknown> => data.tasks.find((x) => x["task"] === id) as Record<string, unknown>;
  const auto = (id: string): Record<string, unknown> => task(id)["autopilot"] as Record<string, unknown>;
  assert.deepEqual([auto("B-session")["runner"], auto("B-session")["pickups"]], ["session", 2]);
  assert.deepEqual([auto("C-subagent")["runner"], auto("C-subagent")["pickups"]], ["subagent", 0]);
  assert.deepEqual([auto("A-none")["runner"], auto("D-weird")["runner"]], [null, null]);
  assert.equal(task("E-idle")["autopilot"], null);
  assert.deepEqual([task("B-session")["context_start"], task("C-subagent")["context_start"], task("A-none")["context_start"]], [100000, 40000, null]);
  const missing = (id: string): Record<string, string> => task(id)["missing"] as Record<string, string>;
  assert.equal(missing("A-none")["context_start"], "unavailable: no Claude Code session id");
  assert.equal(missing("D-weird")["context_start"], "no start stretch was captured");
  assert.equal(missing("A-none")["autopilot.runner"], "the run's start named no runner (not a run of a set)");
  assert.ok(!("autopilot.runner" in missing("B-session")) && !("context_start" in missing("B-session")));
  // Declared order, whatever the order of the ids; the task with no run is in no group.
  const by = data.summary.by_runner;
  assert.deepEqual(Object.keys(by), ["subagent", "session", "none"]);
  assert.deepEqual([by["subagent"]?.["tasks"], by["session"]?.["tasks"], by["none"]?.["tasks"]], [1, 1, 2]);
  assert.deepEqual(by["session"], { ...(by["session"] as object), context_start: stat(1, 100000, 100000, 100000), picked_up: 1, pickups: 2 });
  assert.deepEqual([by["subagent"]?.["picked_up"], by["subagent"]?.["pickups"], by["none"]?.["picked_up"]], [0, 0, 0]);
  assert.deepEqual(by["none"]?.["context_start"], none);
  const text = (await jig(dir, ["metrics"])).out.split("\n");
  assert.ok(text.some((l) => l.startsWith("B-session  unclassified") && l.endsWith("runner session  picked up 2")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("A-none  unclassified") && l.endsWith("runner -")), text.join("\n"));
  assert.ok(text.some((l) => l.startsWith("E-idle  unclassified") && !l.includes("runner")), text.join("\n"));
  const lines = text.filter((l) => l.startsWith("runner "));
  assert.deepEqual(
    lines.map((l) => l.split(":")[0]),
    ["runner subagent", "runner session", "runner none"],
  );
  assert.ok((lines[1] as string).endsWith("context at start 100k, picked up 1"), lines[1]);
});

test("reading writes only the store: the journal, the workspaces and the revision stay as they were", async (t) => {
  const dir = await scene(t);
  const snapshot = (): string => [JOURNAL, ".ai/workspace/tasks/T-1/state", ".ai/workspace/tasks/T-1/autopilot"].map((f) => fs.readFileSync(path.join(dir, f), "utf8")).join("\u0000");
  const before = snapshot();
  const first = JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { revision: number };
  await jig(dir, ["metrics"]);
  const second = JSON.parse((await jig(dir, ["metrics", "--json"])).out) as { revision: number };
  assert.equal(second.revision, first.revision);
  assert.equal(snapshot(), before);
  assert.equal(fs.existsSync(path.join(taskDir(dir, "T-1"), "transcripts")), false);
});

test("--task names one task, live or closed; --since keeps the tasks created, or closed, from that day on", async (t) => {
  const dir = await scene(t);
  const data = async (...args: string[]): Promise<{ tasks: Array<{ task: string }>; summary: { by_class: Record<string, unknown> } }> => (JSON.parse((await jig(dir, ["metrics", "--json", ...args])).out) as { data: never }).data;
  assert.deepEqual((await data("--task", "old-1")).tasks.map((x) => x.task), ["old-1"]);
  assert.deepEqual((await data("--task", "T-1")).tasks.map((x) => x.task), ["T-1"]);
  assert.deepEqual((await data("--since", "2026-12-01")).tasks.map((x) => x.task), ["old-1"]);
  assert.deepEqual(Object.keys((await data("--since", "2026-12-01")).summary.by_class), ["T1"]);
  assert.deepEqual((await data("--since", "2026-01-01")).tasks.map((x) => x.task), ["T-1", "T-2", "old-1"]);
});

test("a task that is nowhere is not-found; a bad day, a missing value and a stranger are usage; none of them writes", async (t) => {
  const dir = await scene(t);
  const code = async (...args: string[]): Promise<[number, string, string]> => {
    const r = await jig(dir, ["metrics", "--json", ...args]);
    return [r.code, (JSON.parse(r.out) as { error: { code: string } }).error.code, r.err];
  };
  assert.deepEqual((await code("--task", "nope")).slice(0, 2), [1, "not-found"]);
  assert.deepEqual((await code("--since", "2026-13-40")).slice(0, 2), [1, "usage"]);
  assert.deepEqual((await code("--since", "yesterday")).slice(0, 2), [1, "usage"]);
  assert.deepEqual((await code("--task")).slice(0, 2), [1, "usage"]);
  assert.deepEqual((await code("--everything")).slice(0, 2), [1, "usage"]);
  const plain = await jig(dir, ["metrics", "--task", "nope"]);
  assert.equal(plain.code, 1);
  assert.ok(plain.err.includes("metrics: unknown task: nope"), plain.err);
});

test("the text report: a line a task with its time, tokens and price, and the medians of each class", async (t) => {
  const dir = await scene(t);
  const r = await jig(dir, ["metrics"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(
    r.out,
    [
      "metrics: 3 task(s), cost at Anthropic API list prices of 2027-01-02 (an estimate; a subscription is not billed per token)",
      "T-1  T2  time 12m  waiting 5m  tokens 5.6M  $10.60  review rounds 2  external reviews -  ci -  findings P0-P2 3  verify -  runner -",
      "T-2  unclassified  time -  waiting -  tokens -  $-  review rounds -  external reviews -  ci -  findings P0-P2 0  verify -",
      "old-1 (closed)  T1  time 17m  waiting 4m  tokens 600k  $2.00  review rounds 1  external reviews -  ci -  findings P0-P2 0  verify -  runner -",
      "T1: 1 task(s), median time 17m, tokens 600k, $2.00, waiting share 25%, after PR share -, external review rounds -, verify runs -, verify time -",
      "T2: 1 task(s), median time 12m, tokens 5.6M, $10.60, waiting share 42%, after PR share -, external review rounds -, verify runs -, verify time -",
      "unclassified: 1 task(s), median time -, tokens -, $-, waiting share -, after PR share -, external review rounds -, verify runs -, verify time -",
      "runner none: 2 task(s), median time 12m, tokens 600k, context at start -, picked up 0",
      "spend: not recorded yet (housekeeping records it once a day)",
      "",
    ].join("\n"),
  );
});

test("an empty clone answers with no tasks and empty summaries; outside Jig it is the usual refusal", async (t) => {
  const dir = taskProject(t);
  const r = await jig(dir, ["metrics", "--json"]);
  const data = (JSON.parse(r.out) as { data: { tasks: unknown[]; summary: unknown } }).data;
  assert.deepEqual([data.tasks, data.summary], [[], { by_class: {}, by_week: {}, by_runner: {}, by_model: {}, by_stage: {}, by_stage_model: {}, by_implement_model: {}, by_context_stage: {}, by_agent_type: {} }]);
  const bare = await jig(tmpDir(t), ["metrics", "--json"]);
  assert.equal(bare.code, 1);
  assert.equal((JSON.parse(bare.out) as { error: { code: string } }).error.code, "not-a-repository");
});

test("summaries: n, mean, the lower median and the nearest-rank p90 over the values that are there", () => {
  assert.deepEqual(summarise([]), none);
  assert.deepEqual(summarise([5]), stat(1, 5, 5, 5));
  assert.deepEqual(summarise([4, 1, 3, 2]), stat(4, 2.5, 2, 4));
  const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 100];
  assert.deepEqual(summarise(ten), stat(10, 14.5, 5, 9));
  assert.equal(isoWeek("2026-12-31"), "2026-W53");
  assert.equal(isoWeek("2027-01-01"), "2026-W53");
  assert.equal(isoWeek("2026-11-27"), "2026-W48");
  assert.equal(isoWeek(null), null);
});
